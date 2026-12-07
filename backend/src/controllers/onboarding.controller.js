'use strict';

const { z } = require('zod');
const {
  OnboardingCandidate,
  OnboardingDocument,
  BackgroundCheck,
  OrientationTask,
  Employee,
  OfficeLocation,
} = require('../models');
const { fields } = require('../middleware/validate');
const ApiError = require('../utils/ApiError');
const asyncHandler = require('../utils/asyncHandler');
const dt = require('../utils/datetime');
const audit = require('../services/audit.service');
const storage = require('../services/storage.service');

/**
 * Onboarding: the pipeline a new hire goes through before they exist as an
 * employee.
 *
 * Three phases, each a tab in the admin UI and each a child table:
 *
 *   documents     paperwork is collected and verified one file at a time
 *   background    identity, employment and criminal checks are run
 *   orientation   the day-one checklist is worked through
 *
 * The phases are deliberately not automatic. `stage` only advances when an
 * admin asks for it and the preceding phase has nothing outstanding, because
 * "this candidate's police verification is clear" is a judgement someone has
 * to make and be recorded as having made. Every transition, every document
 * verdict and every check result is written to the audit log with the
 * reviewer's name attached.
 *
 * The one irreversible step is `convert`: it creates the Employee record and
 * stamps it onto the candidate. After that the candidate row is history — the
 * evidence trail for how that employee came to be hired.
 */

const objectId = (message) => z.string().regex(/^[a-f\d]{24}$/i, message);

/**
 * `z.coerce.boolean()` alone turns the STRING 'false' into true, because
 * every non-empty string is truthy. On a query string that means
 * `?includeConverted=false` would include them, and `force=false` would
 * override a blocked stage change. Normalise the string forms first.
 */
const flag = z.preprocess((v) => {
  if (v === 'false' || v === '0' || v === false) return false;
  if (v === 'true' || v === '1' || v === true) return true;
  return v;
}, z.coerce.boolean().optional());

const DOC_TYPES = [
  'aadhaar',
  'pan',
  'passport',
  'photo',
  'resume',
  'offer_letter',
  'education',
  'experience',
  'relieving_letter',
  'bank',
  'address_proof',
  'police_verification',
  'medical',
  'other',
];

const DOC_STATUSES = ['pending', 'verified', 'rejected', 'resubmit'];
const CHECK_TYPES = [
  'identity',
  'address',
  'employment',
  'education',
  'criminal',
  'reference',
  'credit',
  'medical',
];
const CHECK_STATUSES = ['pending', 'in_progress', 'clear', 'flagged', 'failed', 'not_required'];
const TASK_KEYS = [
  'welcome_session',
  'hr_policies',
  'code_of_conduct',
  'it_setup',
  'email_account',
  'id_card',
  'workplace_tour',
  'safety_training',
  'team_introduction',
  'payroll_setup',
  'attendance_training',
  'probation_brief',
];
const TASK_STATUSES = ['pending', 'scheduled', 'completed', 'skipped'];
const STAGES = ['documents', 'background', 'orientation', 'completed'];
const CANDIDATE_STATUSES = [
  'pending',
  'in_progress',
  'verified',
  'rejected',
  'on_hold',
  'withdrawn',
];

/**
 * The paperwork every hire must produce. Anything outside this list is
 * supporting material: welcome, but not blocking.
 */
const REQUIRED_DOCS = ['aadhaar', 'pan', 'photo', 'resume', 'education', 'bank'];

/** Seeded for every new candidate so the queue is never an empty promise. */
const SEED_CHECKS = ['identity', 'address', 'employment', 'education', 'criminal', 'reference'];

const SEED_TASKS = [
  { task: 'welcome_session', title: 'Welcome and company introduction', owner: 'HR' },
  { task: 'hr_policies', title: 'HR policy walkthrough', owner: 'HR' },
  { task: 'code_of_conduct', title: 'Code of conduct acknowledged', owner: 'HR' },
  { task: 'it_setup', title: 'Laptop and system handover', owner: 'IT' },
  { task: 'email_account', title: 'Email and application access', owner: 'IT' },
  { task: 'id_card', title: 'ID card issued', owner: 'HR' },
  { task: 'workplace_tour', title: 'Office tour and seat allocation', owner: 'HR' },
  // This app's own day-one briefing: how to mark attendance, and why the
  // geofence will refuse a punch from outside the office.
  { task: 'attendance_training', title: 'Attendance QR and geofence briefing', owner: 'HR' },
  {
    task: 'team_introduction',
    title: 'Team and reporting manager introduction',
    owner: 'Reporting Manager',
  },
  { task: 'payroll_setup', title: 'Payroll and bank details recorded', owner: 'Finance' },
];

// ── validation ───────────────────────────────────────────────────────────

const createSchema = z.object({
  name: z.string().trim().min(2, 'Enter the candidate full name').max(120),
  email: z.string().trim().toLowerCase().email('Enter a valid email address'),
  mobile: z.union([fields.mobile, z.literal('')]).optional(),
  department: z.string().trim().min(1).max(80).default('General'),
  designation: z.string().trim().max(80).default(''),
  officeLocation: objectId('Choose the office this candidate will report to')
    .nullable()
    .optional(),
  source: z.enum(['direct', 'referral', 'agency', 'campus', 'internal']).default('direct'),
  joiningDate: fields.dateKey.optional(),
  orientationDate: fields.dateKey.optional(),
  notes: z.string().trim().max(2000).default(''),
});

const updateSchema = createSchema.partial().extend({
  status: z.enum(CANDIDATE_STATUSES).optional(),
});

const listSchema = z.object({
  // Which phase queue to show. 'all' drops the stage filter entirely.
  tab: z.enum(['documents', 'background', 'orientation', 'all']).default('documents'),
  /**
   * The status of the CHILD rows, not the candidate: on the documents tab
   * 'pending' means "has paperwork waiting for review", which is the question
   * that tab exists to answer.
   */
  status: z.string().trim().max(40).optional(),
  docType: z.enum(DOC_TYPES).optional(),
  search: z.string().trim().max(120).optional(),
  officeLocation: objectId('Choose a valid office location').optional(),
  department: z.string().trim().max(80).optional(),
  from: fields.dateKey.optional(),
  to: fields.dateKey.optional(),
  // Converted candidates are history; they are hidden unless asked for.
  includeConverted: flag,
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(200).default(25),
});

const stageSchema = z.object({
  stage: z.enum(STAGES).optional(),
  status: z.enum(CANDIDATE_STATUSES).optional(),
  // Advance even with outstanding items. Recorded in the audit entry.
  force: flag,
  note: z.string().trim().max(1000).optional(),
});

const uploadSchema = z.object({
  docType: z.enum(DOC_TYPES, { errorMap: () => ({ message: 'Choose a document type' }) }),
  label: z.string().trim().max(160).default(''),
  expiresOn: fields.dateKey.optional(),
});

const reviewDocSchema = z.object({
  status: z.enum(['verified', 'rejected', 'resubmit'], {
    errorMap: () => ({ message: 'A review decision must be verified, rejected or resubmit' }),
  }),
  reviewNote: z.string().trim().max(1000).default(''),
});

const checkSchema = z.object({
  status: z.enum(CHECK_STATUSES),
  vendor: z.string().trim().max(120).optional(),
  referenceNo: z.string().trim().max(120).optional(),
  findings: z.string().trim().max(2000).optional(),
});

const taskSchema = z.object({
  status: z.enum(TASK_STATUSES).optional(),
  title: z.string().trim().max(160).optional(),
  owner: z.string().trim().max(80).optional(),
  scheduledOn: fields.dateKey.optional(),
  note: z.string().trim().max(1000).optional(),
});

const convertSchema = z.object({
  employeeId: z
    .string()
    .trim()
    .toUpperCase()
    .min(1, 'Enter the employee ID for their ID card')
    .max(32),
  mobile: fields.mobile,
  officeLocation: objectId('Choose the office this employee reports to'),
  shift: objectId('Choose a valid shift').nullable().optional(),
  joiningDate: fields.dateKey.optional(),
  // Hire anyway, with the outstanding items named in the audit entry.
  force: flag,
});

const checkTypeParam = z.object({
  id: objectId('Must be a valid id'),
  type: z.enum(CHECK_TYPES, { errorMap: () => ({ message: 'Unknown check type' }) }),
});

const taskKeyParam = z.object({
  id: objectId('Must be a valid id'),
  task: z.enum(TASK_KEYS, { errorMap: () => ({ message: 'Unknown orientation task' }) }),
});

// ── helpers ──────────────────────────────────────────────────────────────

/** Treat a typed search term as literal text, never as a pattern. */
function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** The stages a tab covers. Orientation keeps finished candidates visible so
 *  a completed checklist can still be read back. */
const TAB_STAGES = {
  documents: ['documents'],
  background: ['background'],
  orientation: ['orientation', 'completed'],
};

/** Which child table a tab's status filter applies to. */
const TAB_CHILD = {
  documents: { model: () => OnboardingDocument, statuses: DOC_STATUSES },
  background: { model: () => BackgroundCheck, statuses: CHECK_STATUSES },
  orientation: { model: () => OrientationTask, statuses: TASK_STATUSES },
};

async function loadCandidate(id, { populate = true } = {}) {
  const query = OnboardingCandidate.findById(id);
  if (populate) {
    query
      .populate('officeLocation', 'name address timezone')
      .populate('employee', 'employeeId name isActive')
      .populate('createdBy', 'name email');
  }
  const doc = await query;
  if (!doc) throw ApiError.notFound('Candidate not found.');
  return doc;
}

/**
 * Child rows for a set of candidates, in one round trip each.
 *
 * Fetching per candidate inside the list loop is the obvious way to write
 * this and would issue 3 requests per row; with a page of 25 that is 75
 * sequential PostgREST calls for one screen.
 */
async function childrenFor(candidateIds) {
  if (!candidateIds.length) return { documents: [], checks: [], tasks: [] };
  const filter = { candidate: { $in: candidateIds } };
  const [documents, checks, tasks] = await Promise.all([
    OnboardingDocument.find(filter).sort({ createdAt: -1 }).lean(),
    BackgroundCheck.find(filter).lean(),
    OrientationTask.find(filter).lean(),
  ]);
  return { documents, checks, tasks };
}

function groupBy(rows, key) {
  const out = new Map();
  for (const row of rows) {
    const id = String(row[key] && row[key]._id ? row[key]._id : row[key]);
    if (!out.has(id)) out.set(id, []);
    out.get(id).push(row);
  }
  return out;
}

const tally = (rows, field, keys) => {
  const out = Object.fromEntries(keys.map((k) => [k, 0]));
  for (const row of rows) if (row[field] in out) out[row[field]] += 1;
  return out;
};

/**
 * The document rollup the list and detail views both show.
 *
 * `missingRequired` is computed from the documents that are actually
 * *verified*, not merely uploaded — an uploaded-but-rejected Aadhaar card is
 * still a missing Aadhaar card, and treating it as present is exactly the
 * mistake that lets someone through with unverified ID.
 */
function documentSummary(rows) {
  const counts = tally(rows, 'status', DOC_STATUSES);
  const verifiedTypes = new Set(rows.filter((d) => d.status === 'verified').map((d) => d.docType));
  const missingRequired = REQUIRED_DOCS.filter((t) => !verifiedTypes.has(t));
  const todayKey = dt.dateKey(new Date());
  return {
    total: rows.length,
    ...counts,
    missingRequired,
    // A verified document that has since expired is not evidence any more.
    expired: rows.filter((d) => d.expiresOn && d.expiresOn < todayKey).length,
    complete: missingRequired.length === 0 && counts.pending === 0 && counts.resubmit === 0,
  };
}

function backgroundSummary(rows) {
  const counts = tally(rows, 'status', CHECK_STATUSES);
  const outstanding = counts.pending + counts.in_progress;
  /**
   * One failed check fails the whole set; a flag needs a human decision. Only
   * when nothing is outstanding and nothing is adverse is the set clear.
   */
  let verdict = 'pending';
  if (counts.failed > 0) verdict = 'failed';
  else if (counts.flagged > 0) verdict = 'flagged';
  else if (rows.length > 0 && outstanding === 0) verdict = 'clear';
  else if (counts.in_progress > 0) verdict = 'in_progress';

  return { total: rows.length, ...counts, outstanding, verdict, complete: verdict === 'clear' };
}

function orientationSummary(rows) {
  const counts = tally(rows, 'status', TASK_STATUSES);
  // A skipped task is a decision, not an omission, so it counts as settled.
  const settled = counts.completed + counts.skipped;
  return {
    total: rows.length,
    ...counts,
    settled,
    progress: rows.length ? Math.round((settled / rows.length) * 100) : 0,
    complete: rows.length > 0 && settled === rows.length,
  };
}

/** The list-row shape. The detail view returns this plus the child rows. */
function candidateSummary(doc, children) {
  const documents = documentSummary(children.documents || []);
  const background = backgroundSummary(children.checks || []);
  const orientation = orientationSummary(children.tasks || []);

  return {
    id: doc._id,
    name: doc.name,
    email: doc.email,
    mobile: doc.mobile || '',
    department: doc.department,
    designation: doc.designation || '',
    source: doc.source,
    stage: doc.stage,
    status: doc.status,
    joiningDate: doc.joiningDate || null,
    orientationDate: doc.orientationDate || null,
    invitedAt: doc.invitedAt || null,
    completedAt: doc.completedAt || null,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
    notes: doc.notes || '',
    officeLocation: doc.officeLocation || null,
    employee: doc.employee || null,
    createdBy: doc.createdBy || null,
    documents,
    background,
    orientation,
  };
}

/**
 * Create a child row, tolerating the unique index firing because another
 * request got there first.
 *
 * The admin UI will not usually race itself, but the seed runs on create and
 * can also be re-triggered, and a 409 on "set this check to clear" would be
 * an error message about an outcome the user already got.
 */
async function ensureChild(Model, filter, fields_) {
  const existing = await Model.findOne(filter);
  if (existing) return existing;
  try {
    return await Model.create({ ...filter, ...fields_ });
  } catch (err) {
    if (err.code === 11000) {
      const raced = await Model.findOne(filter);
      if (raced) return raced;
    }
    throw err;
  }
}

/** Give a new candidate the standard check set and day-one checklist. */
async function seedPipeline(candidateId) {
  await Promise.all([
    ...SEED_CHECKS.map((checkType) =>
      ensureChild(BackgroundCheck, { candidate: candidateId, checkType }, {})
    ),
    ...SEED_TASKS.map(({ task, title, owner }) =>
      ensureChild(OrientationTask, { candidate: candidateId, task }, { title, owner })
    ),
  ]);
}

/** What still stands in the way of leaving `stage`. Empty means ready. */
function blockers(stage, summaries) {
  const { documents, background, orientation } = summaries;
  if (stage === 'documents') {
    const out = [];
    if (documents.missingRequired.length) {
      out.push(
        `${documents.missingRequired.length} required document(s) not yet verified: ` +
          documents.missingRequired.join(', ')
      );
    }
    if (documents.pending) out.push(`${documents.pending} document(s) awaiting review`);
    if (documents.resubmit) out.push(`${documents.resubmit} document(s) awaiting resubmission`);
    return out;
  }
  if (stage === 'background') {
    const out = [];
    if (background.outstanding) out.push(`${background.outstanding} background check(s) not complete`);
    if (background.flagged) out.push(`${background.flagged} background check(s) flagged for review`);
    if (background.failed) out.push(`${background.failed} background check(s) failed`);
    return out;
  }
  if (stage === 'orientation') {
    const pending = orientation.total - orientation.settled;
    return pending ? [`${pending} orientation task(s) outstanding`] : [];
  }
  return [];
}

async function summariesFor(candidateId) {
  const children = await childrenFor([candidateId]);
  return {
    children,
    summaries: {
      documents: documentSummary(children.documents),
      background: backgroundSummary(children.checks),
      orientation: orientationSummary(children.tasks),
    },
  };
}

// ── candidates ───────────────────────────────────────────────────────────

/**
 * One page of the queue behind a tab.
 *
 * The status and document-type filters are about the child rows, so they are
 * resolved to a set of candidate ids first and then applied as an
 * `_id: { $in }` — which keeps pagination and the total count honest, rather
 * than filtering a page after it has already been counted.
 *
 * A plain function rather than a request handler, because the CSV export
 * needs the same rows and must not be able to drift from what the screen
 * showed.
 */
async function fetchCandidatePage(query) {
  const {
    tab,
    status,
    docType,
    search,
    officeLocation,
    department,
    from,
    to,
    includeConverted,
    page,
    limit,
  } = query;

  const filter = {};
  if (!includeConverted) filter.employee = null;
  if (tab !== 'all') filter.stage = { $in: TAB_STAGES[tab] };
  if (officeLocation) filter.officeLocation = officeLocation;
  if (department) filter.department = department;

  if (from || to) {
    filter.createdAt = {};
    if (from) filter.createdAt.$gte = dt.dateKeyToUtcMidnight(from);
    // `to` is an inclusive day, so the window ends at the next midnight.
    if (to) filter.createdAt.$lt = new Date(dt.dateKeyToUtcMidnight(to).getTime() + 86400000);
  }

  if (search) {
    const rx = new RegExp(escapeRegex(search), 'i');
    filter.$or = [{ name: rx }, { email: rx }, { mobile: rx }, { designation: rx }];
  }

  // Resolve the child-row filters to candidate ids.
  const childFilters = [];
  if (status) {
    const child = TAB_CHILD[tab === 'all' ? 'documents' : tab];
    if (!child.statuses.includes(status)) {
      throw ApiError.badRequest(
        `"${status}" is not a status on this tab. Expected one of: ${child.statuses.join(', ')}.`,
        { code: 'INVALID_STATUS_FILTER' }
      );
    }
    childFilters.push(child.model().find({ status }).select('candidate').lean());
  }
  if (docType) {
    childFilters.push(OnboardingDocument.find({ docType }).select('candidate').lean());
  }

  if (childFilters.length) {
    const sets = await Promise.all(childFilters);
    let ids = null;
    for (const rows of sets) {
      const here = new Set(rows.map((r) => String(r.candidate?._id || r.candidate)));
      ids = ids === null ? here : new Set([...ids].filter((id) => here.has(id)));
    }
    const list = [...(ids || [])];
    // No candidate has such a child row: an empty page, not an unfiltered one.
    if (!list.length) {
      return { data: [], meta: { page, limit, total: 0, pages: 1 } };
    }
    filter._id = { $in: list };
  }

  const [docs, total] = await Promise.all([
    OnboardingCandidate.find(filter)
      .populate('officeLocation', 'name')
      .populate('employee', 'employeeId name')
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    OnboardingCandidate.countDocuments(filter),
  ]);

  const children = await childrenFor(docs.map((d) => d._id));
  const byDoc = groupBy(children.documents, 'candidate');
  const byCheck = groupBy(children.checks, 'candidate');
  const byTask = groupBy(children.tasks, 'candidate');

  return {
    data: docs.map((doc) =>
      candidateSummary(doc, {
        documents: byDoc.get(String(doc._id)) || [],
        checks: byCheck.get(String(doc._id)) || [],
        tasks: byTask.get(String(doc._id)) || [],
      })
    ),
    meta: { page, limit, total, pages: Math.ceil(total / limit) || 1 },
  };
}

/** GET /api/onboarding/candidates */
const listCandidates = asyncHandler(async (req, res) => {
  const { data, meta } = await fetchCandidatePage(req.query);
  res.json({ success: true, data, meta });
});

/** GET /api/onboarding/stats — the tab counters and the KPI tiles. */
const stats = asyncHandler(async (req, res) => {
  const open = { employee: null };
  const [documents, background, orientation, completed, onHold, rejected, total] =
    await Promise.all([
      OnboardingCandidate.countDocuments({ ...open, stage: 'documents' }),
      OnboardingCandidate.countDocuments({ ...open, stage: 'background' }),
      OnboardingCandidate.countDocuments({ ...open, stage: 'orientation' }),
      OnboardingCandidate.countDocuments({ ...open, stage: 'completed' }),
      OnboardingCandidate.countDocuments({ ...open, status: 'on_hold' }),
      OnboardingCandidate.countDocuments({ ...open, status: 'rejected' }),
      OnboardingCandidate.countDocuments({}),
    ]);

  const [pendingDocs, openChecks, openTasks, hired] = await Promise.all([
    OnboardingDocument.countDocuments({ status: 'pending' }),
    BackgroundCheck.countDocuments({ status: { $in: ['pending', 'in_progress'] } }),
    OrientationTask.countDocuments({ status: { $in: ['pending', 'scheduled'] } }),
    OnboardingCandidate.countDocuments({ employee: { $ne: null } }),
  ]);

  res.json({
    success: true,
    data: {
      tabs: { documents, background, orientation: orientation + completed },
      pipeline: { documents, background, orientation, completed, onHold, rejected },
      pendingDocuments: pendingDocs,
      openChecks,
      openTasks,
      hired,
      total,
    },
  });
});

/** GET /api/onboarding/candidates/:id — the full file on one candidate. */
const getCandidate = asyncHandler(async (req, res) => {
  const doc = await loadCandidate(req.params.id);
  const { children, summaries } = await summariesFor(doc._id);

  res.json({
    success: true,
    data: {
      ...candidateSummary(doc, children),
      requiredDocuments: REQUIRED_DOCS,
      documentList: children.documents,
      checkList: children.checks.slice().sort((a, b) => a.checkType.localeCompare(b.checkType)),
      taskList: orderTasks(children.tasks),
      blockers: blockers(doc.stage, summaries),
    },
  });
});

/** Checklist order is the order of the day, not alphabetical. */
function orderTasks(rows) {
  const rank = new Map(TASK_KEYS.map((k, i) => [k, i]));
  return rows.slice().sort((a, b) => (rank.get(a.task) ?? 99) - (rank.get(b.task) ?? 99));
}

const createCandidate = asyncHandler(async (req, res) => {
  const body = req.body;

  // rules.js lowercases on the way in, so this compares like with like.
  const clash = await OnboardingCandidate.findOne({ email: body.email }).lean();
  if (clash) {
    throw ApiError.conflict(
      `${body.email} is already in onboarding (${clash.name}, ${clash.stage} stage).`,
      { code: 'CANDIDATE_EXISTS' }
    );
  }

  if (body.officeLocation) await assertOffice(body.officeLocation);

  const doc = await OnboardingCandidate.create({
    name: body.name,
    email: body.email,
    mobile: body.mobile || '',
    department: body.department,
    designation: body.designation,
    officeLocation: body.officeLocation || null,
    source: body.source,
    notes: body.notes,
    stage: 'documents',
    status: 'pending',
    invitedAt: new Date(),
    ...dateKeyPair('joiningDate', body.joiningDate),
    ...dateKeyPair('orientationDate', body.orientationDate),
    createdBy: req.user._id,
  });

  await seedPipeline(doc._id);

  await audit.record({
    req,
    action: 'onboarding.candidate.create',
    entity: 'OnboardingCandidate',
    entityId: doc._id,
    message: `Started onboarding for ${doc.name} (${doc.email})`,
    meta: { department: doc.department, source: doc.source },
  });

  const { children } = await summariesFor(doc._id);
  res.status(201).json({ success: true, data: candidateSummary(doc, children) });
});

const updateCandidate = asyncHandler(async (req, res) => {
  const doc = await loadCandidate(req.params.id, { populate: false });
  if (doc.employee) {
    throw ApiError.conflict(
      'This candidate has already been converted to an employee. Edit the employee record instead.',
      { code: 'ALREADY_CONVERTED' }
    );
  }

  const body = req.body;
  if (body.email && body.email !== doc.email) {
    const clash = await OnboardingCandidate.findOne({ email: body.email }).lean();
    if (clash && String(clash._id) !== String(doc._id)) {
      throw ApiError.conflict(`${body.email} is already in onboarding.`, {
        code: 'CANDIDATE_EXISTS',
      });
    }
  }
  if (body.officeLocation) await assertOffice(body.officeLocation);

  const assignable = [
    'name',
    'email',
    'mobile',
    'department',
    'designation',
    'source',
    'notes',
    'status',
  ];
  for (const key of assignable) if (key in body) doc[key] = body[key];
  if ('officeLocation' in body) doc.officeLocation = body.officeLocation || null;
  if ('joiningDate' in body) Object.assign(doc, dateKeyPair('joiningDate', body.joiningDate));
  if ('orientationDate' in body) {
    Object.assign(doc, dateKeyPair('orientationDate', body.orientationDate));
  }

  await doc.save();

  await audit.record({
    req,
    action: 'onboarding.candidate.update',
    entity: 'OnboardingCandidate',
    entityId: doc._id,
    message: `Updated onboarding record for ${doc.name}`,
    meta: { changed: Object.keys(body) },
  });

  const fresh = await loadCandidate(doc._id);
  const { children } = await summariesFor(doc._id);
  res.json({ success: true, data: candidateSummary(fresh, children) });
});

/**
 * PATCH /api/onboarding/candidates/:id/stage
 *
 * Moving a candidate forward is refused while the current phase has
 * outstanding work, unless the caller passes `force` — in which case what was
 * outstanding is named in the audit entry, so the override is on the record
 * rather than invisible.
 */
const setStage = asyncHandler(async (req, res) => {
  const doc = await loadCandidate(req.params.id, { populate: false });
  if (doc.employee) {
    throw ApiError.conflict('This candidate is already an employee.', {
      code: 'ALREADY_CONVERTED',
    });
  }

  const { stage, status, force, note } = req.body;
  if (!stage && !status) {
    throw ApiError.badRequest('Nothing to change: pass a stage, a status, or both.', {
      code: 'NOTHING_TO_CHANGE',
    });
  }

  const { summaries } = await summariesFor(doc._id);
  const outstanding = blockers(doc.stage, summaries);

  // Only a forward move is gated. Sending someone back to an earlier phase is
  // how a rejected document gets fixed, so it must always be allowed.
  const movingForward = stage && STAGES.indexOf(stage) > STAGES.indexOf(doc.stage);
  if (movingForward && outstanding.length && !force) {
    throw ApiError.unprocessable(
      `${doc.name} is not ready to leave the ${doc.stage} stage.`,
      { code: 'STAGE_BLOCKED', details: { blockers: outstanding } }
    );
  }

  const previous = { stage: doc.stage, status: doc.status };
  if (stage) doc.stage = stage;
  if (status) doc.status = status;
  // The note explains THIS transition, so it belongs in the audit entry below
  // rather than replacing the candidate notes that describe the whole hire.

  if (doc.stage === 'completed') {
    doc.completedAt = doc.completedAt || new Date();
    if (!status) doc.status = 'verified';
  } else {
    doc.completedAt = null;
    if (!status && doc.status === 'pending') doc.status = 'in_progress';
  }

  await doc.save();

  await audit.record({
    req,
    action: 'onboarding.stage.change',
    entity: 'OnboardingCandidate',
    entityId: doc._id,
    message:
      `${doc.name}: ${previous.stage}/${previous.status} -> ${doc.stage}/${doc.status}` +
      (force && outstanding.length ? ' (forced)' : ''),
    meta: {
      previous,
      stage: doc.stage,
      status: doc.status,
      forced: Boolean(force),
      outstanding,
      ...(note ? { note } : {}),
    },
  });

  const fresh = await loadCandidate(doc._id);
  const { children } = await summariesFor(doc._id);
  res.json({ success: true, data: candidateSummary(fresh, children) });
});

/**
 * POST /api/onboarding/candidates/:id/convert
 *
 * The one irreversible step. Creates the Employee record and stamps it on the
 * candidate, after which the candidate row is the hiring evidence trail and
 * is no longer editable.
 */
const convert = asyncHandler(async (req, res) => {
  const doc = await loadCandidate(req.params.id, { populate: false });
  if (doc.employee) {
    throw ApiError.conflict(`${doc.name} has already been converted to an employee.`, {
      code: 'ALREADY_CONVERTED',
    });
  }
  if (['rejected', 'withdrawn'].includes(doc.status)) {
    throw ApiError.unprocessable(
      `${doc.name} is marked ${doc.status} and cannot be hired. Change the status first.`,
      { code: 'CANDIDATE_NOT_HIREABLE' }
    );
  }

  const body = req.body;
  const office = await assertOffice(body.officeLocation);

  const { summaries } = await summariesFor(doc._id);
  const outstanding = [
    ...blockers('documents', summaries),
    ...blockers('background', summaries),
  ];
  if (outstanding.length && !body.force) {
    throw ApiError.unprocessable(
      `${doc.name} cannot be hired yet: document verification and background checks are not complete.`,
      { code: 'ONBOARDING_INCOMPLETE', details: { blockers: outstanding } }
    );
  }

  // The unique indexes on employees are the real guarantee; these two checks
  // exist so the message names which field collided.
  if (await Employee.findOne({ employeeId: body.employeeId }).select('_id').lean()) {
    throw ApiError.conflict(`Employee ID ${body.employeeId} is already in use.`, {
      code: 'EMPLOYEE_ID_TAKEN',
    });
  }
  if (await Employee.findOne({ mobile: body.mobile }).select('_id').lean()) {
    throw ApiError.conflict(`${body.mobile} is already registered to another employee.`, {
      code: 'MOBILE_TAKEN',
    });
  }

  const employee = await Employee.create({
    employeeId: body.employeeId,
    name: doc.name,
    mobile: body.mobile,
    email: doc.email,
    department: doc.department,
    designation: doc.designation || '',
    officeLocation: body.officeLocation,
    shift: body.shift || null,
    joiningDate: body.joiningDate
      ? dt.dateKeyToUtcMidnight(body.joiningDate)
      : doc.joiningDate
      ? dt.dateKeyToUtcMidnight(doc.joiningDate)
      : new Date(),
  });

  doc.employee = employee._id;
  doc.stage = 'completed';
  doc.status = 'verified';
  doc.completedAt = new Date();
  await doc.save();

  await audit.record({
    req,
    action: 'onboarding.convert',
    entity: 'OnboardingCandidate',
    entityId: doc._id,
    message: `Hired ${doc.name} as ${employee.employeeId} at ${office.name}`,
    meta: {
      employee: employee._id,
      employeeId: employee.employeeId,
      forced: Boolean(body.force),
      outstanding,
    },
  });

  res.status(201).json({
    success: true,
    data: {
      candidate: candidateSummary(await loadCandidate(doc._id), await childrenFor([doc._id])),
      employee: {
        id: employee._id,
        employeeId: employee.employeeId,
        name: employee.name,
        department: employee.department,
      },
    },
  });
});

/**
 * DELETE /api/onboarding/candidates/:id
 *
 * Deleting takes the uploaded identity documents with it — that is the point,
 * since a withdrawn candidate's Aadhaar scan should not sit on disk forever.
 * The row is snapshotted into the audit log first.
 */
const removeCandidate = asyncHandler(async (req, res) => {
  const doc = await loadCandidate(req.params.id, { populate: false });
  if (doc.employee) {
    throw ApiError.conflict(
      'This candidate is now an employee; the hiring record cannot be deleted. ' +
        'Deactivate the employee instead.',
      { code: 'ALREADY_CONVERTED' }
    );
  }

  const files = await OnboardingDocument.find({ candidate: doc._id })
    .select('fileKey docType')
    .lean();

  await audit.record({
    req,
    action: 'onboarding.candidate.delete',
    entity: 'OnboardingCandidate',
    entityId: doc._id,
    message: `Deleted onboarding record for ${doc.name} (${doc.email})`,
    meta: {
      snapshot: {
        name: doc.name,
        email: doc.email,
        department: doc.department,
        stage: doc.stage,
        status: doc.status,
      },
      documents: files.map((f) => f.docType),
    },
  });

  // The child rows go with the parent through `on delete cascade`; the stored
  // bytes do not, so they are removed explicitly. A storage failure must not
  // leave the row behind, so these are best-effort and logged.
  for (const file of files) {
    await storage.remove(file.fileKey).catch((err) => {
      console.error('[onboarding] could not delete stored file', file.fileKey, err.message);
    });
  }

  await OnboardingCandidate.findByIdAndDelete(doc._id);
  res.json({ success: true, data: { message: `${doc.name} removed from onboarding.` } });
});

// ── documents ────────────────────────────────────────────────────────────

/** POST /api/onboarding/candidates/:id/documents (multipart) */
const uploadDocument = asyncHandler(async (req, res) => {
  const candidate = await loadCandidate(req.params.id, { populate: false });
  if (candidate.employee) {
    throw ApiError.conflict('This candidate is already an employee.', {
      code: 'ALREADY_CONVERTED',
    });
  }
  if (!req.file) {
    throw ApiError.badRequest('Attach the document file.', { code: 'NO_FILE' });
  }

  const stored = await storage.saveDocument(req.file);

  const doc = await OnboardingDocument.create({
    candidate: candidate._id,
    docType: req.body.docType,
    label: req.body.label || '',
    fileKey: stored.key,
    fileUrl: stored.url,
    mime: stored.mime,
    sizeBytes: stored.sizeBytes,
    status: 'pending',
    uploadedBy: req.user._id,
    ...(req.body.expiresOn ? { expiresOn: req.body.expiresOn } : {}),
  });

  // An upload is the first sign of movement, so the pipeline stops saying
  // 'pending' the moment paperwork starts arriving.
  if (candidate.status === 'pending') {
    candidate.status = 'in_progress';
    await candidate.save();
  }

  await audit.record({
    req,
    action: 'onboarding.document.upload',
    entity: 'OnboardingDocument',
    entityId: doc._id,
    message: `Uploaded ${doc.docType} for ${candidate.name}`,
    meta: { candidate: candidate._id, mime: doc.mime, sizeBytes: doc.sizeBytes },
  });

  res.status(201).json({ success: true, data: doc });
});

/** POST /api/onboarding/documents/:id/review */
const reviewDocument = asyncHandler(async (req, res) => {
  const doc = await OnboardingDocument.findById(req.params.id);
  if (!doc) throw ApiError.notFound('Document not found.');

  const { status, reviewNote } = req.body;
  if (status !== 'verified' && !reviewNote) {
    throw ApiError.badRequest(
      'Say why the document was rejected — the candidate needs to know what to fix.',
      { code: 'REVIEW_NOTE_REQUIRED' }
    );
  }

  doc.status = status;
  doc.reviewNote = reviewNote || '';
  doc.reviewedBy = req.user._id;
  doc.reviewedAt = new Date();
  await doc.save();

  const candidate = await OnboardingCandidate.findById(doc.candidate);
  if (candidate && candidate.status === 'pending') {
    candidate.status = 'in_progress';
    await candidate.save();
  }

  await audit.record({
    req,
    action: `onboarding.document.${status}`,
    entity: 'OnboardingDocument',
    entityId: doc._id,
    message: `${status === 'verified' ? 'Verified' : 'Returned'} ${doc.docType} for ${
      candidate?.name || 'candidate'
    }`,
    meta: { candidate: doc.candidate, status, reviewNote: doc.reviewNote },
  });

  res.json({ success: true, data: doc });
});

/** DELETE /api/onboarding/documents/:id */
const removeDocument = asyncHandler(async (req, res) => {
  const doc = await OnboardingDocument.findById(req.params.id);
  if (!doc) throw ApiError.notFound('Document not found.');

  await audit.record({
    req,
    action: 'onboarding.document.delete',
    entity: 'OnboardingDocument',
    entityId: doc._id,
    message: `Deleted ${doc.docType} document`,
    meta: { candidate: doc.candidate, docType: doc.docType, status: doc.status },
  });

  await storage.remove(doc.fileKey).catch((err) => {
    console.error('[onboarding] could not delete stored file', doc.fileKey, err.message);
  });
  await OnboardingDocument.findByIdAndDelete(doc._id);

  res.json({ success: true, data: { message: 'Document removed.' } });
});

// ── background checks ────────────────────────────────────────────────────

/** PUT /api/onboarding/candidates/:id/checks/:type */
const setCheck = asyncHandler(async (req, res) => {
  const candidate = await loadCandidate(req.params.id, { populate: false });
  const { type } = req.params;
  const body = req.body;

  const check = await ensureChild(BackgroundCheck, { candidate: candidate._id, checkType: type }, {});

  const previous = check.status;
  check.status = body.status;
  if ('vendor' in body) check.vendor = body.vendor || '';
  if ('referenceNo' in body) check.referenceNo = body.referenceNo || '';
  if ('findings' in body) check.findings = body.findings || '';
  check.reviewedBy = req.user._id;

  if (body.status === 'in_progress' && !check.initiatedAt) check.initiatedAt = new Date();
  if (['clear', 'flagged', 'failed', 'not_required'].includes(body.status)) {
    check.completedAt = new Date();
  } else {
    check.completedAt = null;
  }

  await check.save();

  if (candidate.status === 'pending') {
    candidate.status = 'in_progress';
    await candidate.save();
  }

  await audit.record({
    req,
    action: 'onboarding.background.update',
    entity: 'BackgroundCheck',
    entityId: check._id,
    message: `${candidate.name}: ${type} check ${previous} -> ${check.status}`,
    meta: {
      candidate: candidate._id,
      checkType: type,
      previous,
      status: check.status,
      vendor: check.vendor,
    },
  });

  res.json({ success: true, data: check });
});

// ── orientation ──────────────────────────────────────────────────────────

/** PUT /api/onboarding/candidates/:id/tasks/:task */
const setTask = asyncHandler(async (req, res) => {
  const candidate = await loadCandidate(req.params.id, { populate: false });
  const { task } = req.params;
  const body = req.body;

  const seed = SEED_TASKS.find((t) => t.task === task);
  const row = await ensureChild(
    OrientationTask,
    { candidate: candidate._id, task },
    { title: seed?.title || '', owner: seed?.owner || '' }
  );

  const previous = row.status;
  if ('status' in body) row.status = body.status;
  if ('title' in body) row.title = body.title;
  if ('owner' in body) row.owner = body.owner;
  if ('note' in body) row.note = body.note;
  if ('scheduledOn' in body) row.scheduledOn = body.scheduledOn || null;

  if (row.status === 'completed') {
    row.completedAt = row.completedAt || new Date();
    row.completedBy = req.user._id;
  } else {
    row.completedAt = null;
    row.completedBy = null;
  }

  await row.save();

  await audit.record({
    req,
    action: 'onboarding.orientation.update',
    entity: 'OrientationTask',
    entityId: row._id,
    message: `${candidate.name}: ${task} ${previous} -> ${row.status}`,
    meta: { candidate: candidate._id, task, previous, status: row.status },
  });

  res.json({ success: true, data: row });
});

/**
 * POST /api/onboarding/candidates/:id/reset-checklist
 * Re-seeds anything missing — used after a check type or task is added to the
 * enum, so existing candidates pick it up without a data migration.
 */
const reseed = asyncHandler(async (req, res) => {
  const candidate = await loadCandidate(req.params.id, { populate: false });
  await seedPipeline(candidate._id);
  const { children } = await summariesFor(candidate._id);
  res.json({
    success: true,
    data: {
      checkList: children.checks,
      taskList: orderTasks(children.tasks),
    },
  });
});

// ── export ───────────────────────────────────────────────────────────────

/**
 * GET /api/onboarding/candidates.csv
 *
 * The Export button. Same filters as the list, but every matching row rather
 * than the current page — an export of page 1 of 7 is a trap.
 */
const exportCsv = asyncHandler(async (req, res) => {
  const rows = [];

  // 50 pages of 200 is a 10,000-row ceiling. Past that the export is the
  // wrong tool, and an unbounded loop here would be a memory problem rather
  // than a useful spreadsheet.
  for (let page = 1; page <= 50; page += 1) {
    // eslint-disable-next-line no-await-in-loop
    const payload = await fetchCandidatePage({ ...req.query, page, limit: 200 });
    rows.push(...payload.data);
    if (page >= payload.meta.pages) break;
  }

  const header = [
    'Name',
    'Email',
    'Mobile',
    'Department',
    'Designation',
    'Office',
    'Source',
    'Stage',
    'Status',
    'Joining Date',
    'Orientation Date',
    'Documents Uploaded',
    'Documents Verified',
    'Documents Pending',
    'Documents Rejected',
    'Missing Required',
    'Background Verdict',
    'Checks Outstanding',
    'Orientation Progress %',
    'Employee ID',
    'Added On',
  ];

  // Prefix anything a spreadsheet would evaluate, so a candidate name of
  // "=cmd|..." cannot become a CSV-injection payload. Same rule as the
  // attendance report.
  const cell = (v) => {
    const s = String(v ?? '');
    const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
    return `"${safe.replace(/"/g, '""')}"`;
  };

  const lines = [header.map(cell).join(',')];
  for (const r of rows) {
    lines.push(
      [
        r.name,
        r.email,
        r.mobile,
        r.department,
        r.designation,
        r.officeLocation?.name || '',
        r.source,
        r.stage,
        r.status,
        r.joiningDate || '',
        r.orientationDate || '',
        r.documents.total,
        r.documents.verified,
        r.documents.pending,
        r.documents.rejected,
        r.documents.missingRequired.join('; '),
        r.background.verdict,
        r.background.outstanding,
        r.orientation.progress,
        r.employee?.employeeId || '',
        new Date(r.createdAt).toISOString().slice(0, 10),
      ]
        .map(cell)
        .join(',')
    );
  }

  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="onboarding-${req.query.tab}-${dt.dateKey(new Date())}.csv"`
  );
  res.send(`﻿${lines.join('\r\n')}\r\n`);
});

// ── shared assertions ────────────────────────────────────────────────────

async function assertOffice(id) {
  const office = await OfficeLocation.findById(id).select('name isActive').lean();
  if (!office) {
    throw ApiError.badRequest('That office location does not exist.', {
      code: 'OFFICE_NOT_FOUND',
    });
  }
  if (office.isActive === false) {
    throw ApiError.badRequest(
      `${office.name} is deactivated, so it cannot take new staff. Pick an active office.`,
      { code: 'OFFICE_INACTIVE' }
    );
  }
  return office;
}

/**
 * A date key plus its UTC-midnight twin, matching the holidays convention:
 * the calendar day is the fact, the timestamp exists so SQL can compare.
 */
function dateKeyPair(field, key) {
  if (!key) return { [field]: null, [`${field}At`]: null };
  if (!dt.isValidDateKey(key)) {
    throw ApiError.badRequest('That is not a valid calendar date.', { code: 'INVALID_DATE' });
  }
  return { [field]: key, [`${field}At`]: dt.dateKeyToUtcMidnight(key) };
}

module.exports = {
  schemas: {
    createSchema,
    updateSchema,
    listSchema,
    stageSchema,
    uploadSchema,
    reviewDocSchema,
    checkSchema,
    taskSchema,
    convertSchema,
    checkTypeParam,
    taskKeyParam,
  },
  constants: {
    DOC_TYPES,
    DOC_STATUSES,
    CHECK_TYPES,
    CHECK_STATUSES,
    TASK_KEYS,
    TASK_STATUSES,
    STAGES,
    CANDIDATE_STATUSES,
    REQUIRED_DOCS,
    SEED_TASKS,
  },
  /**
   * The pure rollup functions, exported for scripts/supabase-contract-test.js.
   * They encode the two judgements this module turns on — what counts as a
   * missing document, and when a set of background checks is clear — and both
   * are worth asserting directly rather than only through an HTTP round trip.
   */
  internals: { documentSummary, backgroundSummary, orientationSummary, blockers },
  listCandidates,
  stats,
  getCandidate,
  createCandidate,
  updateCandidate,
  setStage,
  convert,
  removeCandidate,
  uploadDocument,
  reviewDocument,
  removeDocument,
  setCheck,
  setTask,
  reseed,
  exportCsv,
};
