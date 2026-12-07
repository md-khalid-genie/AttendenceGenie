'use strict';

const crypto = require('crypto');
const { z } = require('zod');
const {
  ExitRequest,
  ExitClearance,
  ExitDocument,
  ExitSettlement,
  Employee,
  User,
} = require('../models');
const { fields } = require('../middleware/validate');
const ApiError = require('../utils/ApiError');
const asyncHandler = require('../utils/asyncHandler');
const dt = require('../utils/datetime');
const audit = require('../services/audit.service');
const storage = require('../services/storage.service');

/**
 * Offboarding: everything between "I resign" and the moment the badge stops
 * working.
 *
 * Four phases, each a tab in the admin UI and each a child table:
 *
 *   request      the resignation is recorded, then approved or rejected
 *   clearance    every department signs off that nothing is outstanding
 *   documents    the relieving and experience letters are issued
 *   settlement   full & final is computed, approved and paid
 *
 * The shape deliberately mirrors onboarding.controller.js, because it is the
 * same problem run backwards and an admin should not have to learn a second
 * set of habits. The differences are the ones that matter:
 *
 *   - An exit always points at a real employee. There is no equivalent of a
 *     candidate who might never join.
 *   - The irreversible step is `complete`, and it REMOVES access rather than
 *     granting it: the employee is deactivated and, critically, any JWT they
 *     are already holding is invalidated. Marking a row inactive while a live
 *     session keeps working is not offboarding, it is paperwork.
 *   - Money is involved, so the settlement totals are generated columns in
 *     Postgres (008_offboarding.sql). Nothing here computes a total; it only
 *     writes components and reads what the database derived.
 */

const objectId = (message) => z.string().regex(/^[a-f\d]{24}$/i, message);

/**
 * `z.coerce.boolean()` alone turns the STRING 'false' into true, because
 * every non-empty string is truthy — so `?includeClosed=false` would include
 * them and `force=false` would override a blocked transition. Same guard as
 * the onboarding controller.
 */
const flag = z.preprocess((v) => {
  if (v === 'false' || v === '0' || v === false) return false;
  if (v === 'true' || v === '1' || v === true) return true;
  return v;
}, z.coerce.boolean().optional());

/** A money field: two decimals, never negative, never absurd. */
const money = z.coerce
  .number()
  .min(0, 'Amount cannot be negative')
  .max(99999999.99, 'Amount is larger than this field allows')
  .refine((n) => Number.isFinite(n), 'Enter a valid amount');

const EXIT_TYPES = [
  'resignation',
  'termination',
  'retirement',
  'end_of_contract',
  'absconding',
  'layoff',
];
const EXIT_STATUSES = ['pending', 'approved', 'rejected', 'withdrawn', 'completed'];
const EXIT_STAGES = ['request', 'clearance', 'documents', 'settlement', 'completed'];

const CLEARANCE_DEPARTMENTS = [
  'it',
  'finance',
  'hr',
  'admin',
  'reporting_manager',
  'projects',
  'security',
];
const CLEARANCE_STATUSES = ['pending', 'in_progress', 'cleared', 'blocked', 'not_applicable'];

const DOC_TYPES = [
  'relieving_letter',
  'experience_letter',
  'service_certificate',
  'noc',
  'settlement_statement',
  'resignation_letter',
  'handover_note',
  'other',
];
const DOC_STATUSES = ['pending', 'issued', 'revoked', 'not_applicable'];

const SETTLEMENT_STATUSES = ['pending', 'computed', 'approved', 'paid', 'on_hold'];

/**
 * The two letters an employee is entitled to leave with. Anything else in
 * DOC_TYPES is situational and does not hold up the exit.
 */
const REQUIRED_DOCS = ['relieving_letter', 'experience_letter'];

/** Seeded on every new exit so no tab is ever an empty promise. */
const SEED_CLEARANCES = ['it', 'finance', 'hr', 'admin', 'reporting_manager'];
const SEED_DOCUMENTS = ['relieving_letter', 'experience_letter'];

// ── validation ───────────────────────────────────────────────────────────

const createSchema = z.object({
  employee: objectId('Choose the employee who is leaving'),
  exitType: z.enum(EXIT_TYPES).default('resignation'),
  reason: z.string().trim().max(2000).default(''),
  resignationDate: fields.dateKey.optional(),
  lastWorkingDate: fields.dateKey.optional(),
  noticePeriodDays: z.coerce.number().int().min(0).max(365).default(0),
  noticeWaived: flag,
  notes: z.string().trim().max(2000).default(''),
});

const updateSchema = z.object({
  exitType: z.enum(EXIT_TYPES).optional(),
  reason: z.string().trim().max(2000).optional(),
  resignationDate: fields.dateKey.optional(),
  lastWorkingDate: fields.dateKey.optional(),
  noticePeriodDays: z.coerce.number().int().min(0).max(365).optional(),
  noticeWaived: flag,
  rehireEligible: z.preprocess((v) => {
    // Three-valued on purpose: absent leaves the judgement unmade.
    if (v === '' || v === null || v === 'null') return null;
    if (v === 'false' || v === '0' || v === false) return false;
    if (v === 'true' || v === '1' || v === true) return true;
    return v;
  }, z.boolean().nullable().optional()),
  exitInterviewDone: flag,
  exitInterviewNotes: z.string().trim().max(4000).optional(),
  notes: z.string().trim().max(2000).optional(),
});

const listSchema = z.object({
  tab: z
    .enum(['requests', 'clearance', 'relieving', 'experience', 'settlement'])
    .default('requests'),
  /**
   * On the requests tab this is the status of the exit itself. On every other
   * tab it is the status of that tab's CHILD rows — "which exits have a
   * blocked clearance" is the question the clearance tab exists to answer.
   */
  status: z.string().trim().max(40).optional(),
  exitType: z.enum(EXIT_TYPES).optional(),
  department: z.string().trim().max(80).optional(),
  search: z.string().trim().max(120).optional(),
  from: fields.dateKey.optional(),
  to: fields.dateKey.optional(),
  // Rejected, withdrawn and completed exits are history; hidden unless asked.
  includeClosed: flag,
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(200).default(25),
});

const decideSchema = z.object({
  decision: z.enum(['approved', 'rejected', 'withdrawn'], {
    errorMap: () => ({ message: 'A decision must be approved, rejected or withdrawn' }),
  }),
  lastWorkingDate: fields.dateKey.optional(),
  note: z.string().trim().max(1000).default(''),
});

const stageSchema = z.object({
  stage: z.enum(EXIT_STAGES).optional(),
  force: flag,
  note: z.string().trim().max(1000).optional(),
});

const clearanceSchema = z.object({
  status: z.enum(CLEARANCE_STATUSES),
  duesAmount: money.optional(),
  assetsPending: z.string().trim().max(1000).optional(),
  remarks: z.string().trim().max(2000).optional(),
});

const documentSchema = z.object({
  status: z.enum(DOC_STATUSES),
  referenceNo: z.string().trim().max(64).optional(),
  issuedOn: fields.dateKey.optional(),
  revokeReason: z.string().trim().max(1000).optional(),
  notes: z.string().trim().max(1000).optional(),
});

const uploadSchema = z.object({
  docType: z.enum(DOC_TYPES, { errorMap: () => ({ message: 'Choose a document type' }) }),
  referenceNo: z.string().trim().max(64).default(''),
  issuedOn: fields.dateKey.optional(),
});

const settlementSchema = z.object({
  status: z.enum(SETTLEMENT_STATUSES).optional(),
  pendingSalary: money.optional(),
  leaveEncashment: money.optional(),
  bonus: money.optional(),
  gratuity: money.optional(),
  otherEarnings: money.optional(),
  noticeRecovery: money.optional(),
  assetRecovery: money.optional(),
  advanceRecovery: money.optional(),
  otherDeductions: money.optional(),
  payableOn: fields.dateKey.optional(),
  paidOn: fields.dateKey.optional(),
  paymentReference: z.string().trim().max(120).optional(),
  remarks: z.string().trim().max(2000).optional(),
});

const completeSchema = z.object({
  // Finish the exit with items still outstanding. Named in the audit entry.
  force: flag,
  note: z.string().trim().max(1000).optional(),
});

const clearanceParam = z.object({
  id: objectId('Must be a valid id'),
  department: z.enum(CLEARANCE_DEPARTMENTS, {
    errorMap: () => ({ message: 'Unknown clearance department' }),
  }),
});

const docTypeParam = z.object({
  id: objectId('Must be a valid id'),
  docType: z.enum(DOC_TYPES, { errorMap: () => ({ message: 'Unknown document type' }) }),
});

// ── helpers ──────────────────────────────────────────────────────────────

/** Treat a typed search term as literal text, never as a pattern. */
function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** PostgREST may hand numeric back as a string; money must never be NaN. */
const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

/** Round to paise, so 0.1 + 0.2 never shows up as 0.30000000000000004. */
const money2 = (n) => Math.round(num(n) * 100) / 100;

/** Which child table a tab's status filter applies to. */
const TAB_CHILD = {
  requests: null, // the status filter is the exit's own status
  clearance: { model: () => ExitClearance, statuses: CLEARANCE_STATUSES },
  relieving: {
    model: () => ExitDocument,
    statuses: DOC_STATUSES,
    extra: { docType: 'relieving_letter' },
  },
  experience: {
    model: () => ExitDocument,
    statuses: DOC_STATUSES,
    extra: { docType: 'experience_letter' },
  },
  settlement: { model: () => ExitSettlement, statuses: SETTLEMENT_STATUSES },
};

/**
 * A unique, human-readable handle. Collisions are vanishingly unlikely but
 * not impossible, and the unique index would turn one into a 409 on an
 * otherwise valid resignation — so it retries rather than failing.
 */
async function nextExitCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no I/O/0/1
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const bytes = crypto.randomBytes(6);
    const code = `EXIT-${[...bytes].map((b) => alphabet[b % alphabet.length]).join('')}`;
    // eslint-disable-next-line no-await-in-loop
    const taken = await ExitRequest.findOne({ exitCode: code }).select('_id').lean();
    if (!taken) return code;
  }
  throw ApiError.conflict('Could not allocate an exit code. Try again.', {
    code: 'EXIT_CODE_EXHAUSTED',
  });
}

async function loadRequest(id, { populate = true } = {}) {
  const query = ExitRequest.findById(id);
  if (populate) {
    query
      .populate('employee', 'employeeId name email mobile department designation isActive')
      .populate('decidedBy', 'name email')
      .populate('createdBy', 'name email');
  }
  const doc = await query;
  if (!doc) throw ApiError.notFound('Exit request not found.');
  return doc;
}

/**
 * Child rows for a set of exits, three round trips total.
 *
 * The obvious loop would issue three requests per row; a page of 25 would be
 * 75 sequential PostgREST calls to paint one screen.
 */
async function childrenFor(exitIds) {
  if (!exitIds.length) return { clearances: [], documents: [], settlements: [] };
  const filter = { exitRequest: { $in: exitIds } };
  const [clearances, documents, settlements] = await Promise.all([
    ExitClearance.find(filter).lean(),
    ExitDocument.find(filter).lean(),
    ExitSettlement.find(filter).lean(),
  ]);
  return { clearances, documents, settlements };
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
 * The no-dues rollup.
 *
 * `complete` is pessimistic in the same way the onboarding background verdict
 * is: a department that has not answered is not a department that cleared.
 * `duesOutstanding` is the money side — it is what the settlement has to
 * recover before anyone signs a relieving letter.
 */
function clearanceSummary(rows) {
  const counts = tally(rows, 'status', CLEARANCE_STATUSES);
  const outstanding = counts.pending + counts.in_progress;
  const duesOutstanding = money2(
    rows.filter((r) => r.status !== 'cleared').reduce((sum, r) => sum + num(r.duesAmount), 0)
  );
  const blockedBy = rows.filter((r) => r.status === 'blocked').map((r) => r.department);
  return {
    total: rows.length,
    ...counts,
    outstanding,
    blockedBy,
    duesOutstanding,
    settled: counts.cleared + counts.not_applicable,
    complete: rows.length > 0 && outstanding === 0 && counts.blocked === 0,
  };
}

/**
 * The letters rollup.
 *
 * A letter counts as delivered only when it is `issued` — a revoked relieving
 * letter is not a relieving letter, and treating it as one would let somebody
 * leave holding a document the company has withdrawn.
 */
function documentSummary(rows) {
  const counts = tally(rows, 'status', DOC_STATUSES);
  const issuedTypes = new Set(rows.filter((d) => d.status === 'issued').map((d) => d.docType));
  const waivedTypes = new Set(
    rows.filter((d) => d.status === 'not_applicable').map((d) => d.docType)
  );
  const missingRequired = REQUIRED_DOCS.filter(
    (t) => !issuedTypes.has(t) && !waivedTypes.has(t)
  );
  return {
    total: rows.length,
    ...counts,
    issuedTypes: [...issuedTypes],
    missingRequired,
    withFile: rows.filter((d) => d.fileKey).length,
    complete: missingRequired.length === 0,
  };
}

/**
 * The full & final rollup.
 *
 * The totals are read from the generated columns, never recomputed here —
 * that is the whole point of generating them. `duesFromClearances` is carried
 * alongside so the UI can say when the recovery lines do not yet reflect what
 * the departments recorded.
 */
function settlementSummary(row, clearances) {
  const duesFromClearances = money2(
    (clearances || [])
      .filter((r) => r.status !== 'cleared')
      .reduce((sum, r) => sum + num(r.duesAmount), 0)
  );
  if (!row) {
    return {
      exists: false,
      status: 'pending',
      gross: 0,
      deductions: 0,
      net: 0,
      currency: 'INR',
      duesFromClearances,
      duesCovered: duesFromClearances === 0,
      complete: false,
    };
  }
  const recovered = money2(num(row.assetRecovery) + num(row.advanceRecovery));
  return {
    exists: true,
    status: row.status,
    currency: row.currency || 'INR',
    gross: money2(row.grossAmount),
    deductions: money2(row.totalDeductions),
    net: money2(row.netAmount),
    payableOn: row.payableOn || null,
    paidOn: row.paidOn || null,
    paymentReference: row.paymentReference || '',
    duesFromClearances,
    // Not an error on its own — an admin may be mid-edit — but the UI says so.
    duesCovered: recovered >= duesFromClearances,
    complete: row.status === 'paid',
  };
}

/** The row shape the list and the drawer both render. */
function exitSummary(doc, children) {
  const clearances = children.clearances || [];
  const documents = children.documents || [];
  const settlement = (children.settlements || [])[0] || null;

  const clearance = clearanceSummary(clearances);
  const docs = documentSummary(documents);
  const settle = settlementSummary(settlement, clearances);

  const todayKey = dt.dateKey(new Date());
  return {
    ...doc,
    clearance,
    documents: docs,
    settlement: settle,
    // Positive = still to come, negative = already gone. Null when unknown.
    daysToLastWorkingDay: doc.lastWorkingDate
      ? Math.round(
          (dt.dateKeyToUtcMidnight(doc.lastWorkingDate).getTime() -
            dt.dateKeyToUtcMidnight(todayKey).getTime()) /
            86400000
        )
      : null,
    progress: progressFor(doc, { clearance, documents: docs, settlement: settle }),
  };
}

/** A single 0-100 number for the list's progress bar. Four equal phases. */
function progressFor(doc, summaries) {
  if (doc.status === 'completed') return 100;
  if (doc.status === 'rejected' || doc.status === 'withdrawn') return 0;
  let done = 0;
  if (doc.status === 'approved' || doc.stage !== 'request') done += 1;
  if (summaries.clearance.complete) done += 1;
  if (summaries.documents.complete) done += 1;
  if (summaries.settlement.complete) done += 1;
  return Math.round((done / 4) * 100);
}

async function ensureChild(Model, filter, fields_) {
  const existing = await Model.findOne(filter);
  if (existing) return existing;
  try {
    return await Model.create({ ...filter, ...fields_ });
  } catch (err) {
    // Two admins opening the same exit at once; the index did its job.
    if (err.code === 11000) {
      const raced = await Model.findOne(filter);
      if (raced) return raced;
    }
    throw err;
  }
}

/** Give a new exit its standard clearance set, letters and settlement row. */
async function seedExit(exitId) {
  await Promise.all([
    ...SEED_CLEARANCES.map((department) =>
      ensureChild(ExitClearance, { exitRequest: exitId, department }, {})
    ),
    ...SEED_DOCUMENTS.map((docType) =>
      ensureChild(ExitDocument, { exitRequest: exitId, docType }, {})
    ),
    ensureChild(ExitSettlement, { exitRequest: exitId }, {}),
  ]);
}

/**
 * What still stands in the way of leaving `stage`. Empty means ready.
 *
 * The documents rule is the one worth stating plainly: a relieving letter is
 * a statement that the person left with nothing outstanding. Issuing one
 * while a department has them blocked makes the company's own letter false,
 * so clearance gates documents and not the other way round.
 */
function blockers(doc, stage, summaries) {
  const { clearance, documents, settlement } = summaries;

  if (stage === 'request') {
    if (doc.status === 'pending') return ['the exit request has not been approved yet'];
    if (doc.status === 'rejected') return ['the exit request was rejected'];
    if (doc.status === 'withdrawn') return ['the exit request was withdrawn'];
    return [];
  }

  if (stage === 'clearance') {
    const out = [];
    if (!clearance.total) out.push('no clearance departments have been set up');
    if (clearance.outstanding) {
      out.push(`${clearance.outstanding} department(s) have not signed off`);
    }
    if (clearance.blocked) {
      out.push(`${clearance.blocked} department(s) blocked: ${clearance.blockedBy.join(', ')}`);
    }
    return out;
  }

  if (stage === 'documents') {
    const out = [];
    if (documents.missingRequired.length) {
      out.push(`${documents.missingRequired.join(' and ')} not issued`);
    }
    if (documents.revoked) out.push(`${documents.revoked} letter(s) revoked`);
    return out;
  }

  if (stage === 'settlement') {
    const out = [];
    if (!settlement.exists) out.push('no settlement has been prepared');
    else if (settlement.status !== 'paid') {
      out.push(`full & final settlement is ${settlement.status}, not paid`);
    }
    if (!settlement.duesCovered) {
      out.push(
        `${settlement.duesFromClearances} in recorded dues is not reflected in the recovery lines`
      );
    }
    return out;
  }

  return [];
}

async function summariesFor(exitId) {
  const children = await childrenFor([exitId]);
  return {
    children,
    summaries: {
      clearance: clearanceSummary(children.clearances),
      documents: documentSummary(children.documents),
      settlement: settlementSummary(children.settlements[0] || null, children.clearances),
    },
  };
}

/**
 * A date key plus its UTC-midnight twin, matching the holidays and onboarding
 * convention: the calendar day is the fact, the timestamp lets SQL compare.
 */
function dateKeyPair(field, key) {
  if (key === undefined) return {};
  if (key === null || key === '') return { [field]: null, [`${field}At`]: null };
  if (!dt.isValidDateKey(key)) {
    throw ApiError.badRequest('That is not a valid calendar date.', { code: 'INVALID_DATE' });
  }
  return { [field]: key, [`${field}At`]: dt.dateKeyToUtcMidnight(key) };
}

function assign(doc, patch) {
  for (const [k, v] of Object.entries(patch)) doc[k] = v;
}

// ── exit requests ────────────────────────────────────────────────────────

/**
 * One page of the queue behind a tab.
 *
 * As in onboarding, a child-row status filter is resolved to a set of exit
 * ids first and then applied as `_id: { $in }`, so pagination and the total
 * count stay honest instead of filtering a page that has already been counted.
 *
 * A plain function rather than a handler, because the CSV export needs the
 * same rows and must not be able to drift from what the screen showed.
 */
async function fetchExitPage(query) {
  const { tab, status, exitType, department, search, from, to, includeClosed, page, limit } =
    query;

  const filter = {};
  if (!includeClosed) filter.status = { $in: ['pending', 'approved'] };
  if (exitType) filter.exitType = exitType;

  if (from || to) {
    filter.createdAt = {};
    if (from) filter.createdAt.$gte = dt.dateKeyToUtcMidnight(from);
    // `to` is an inclusive day, so the window ends at the next midnight.
    if (to) filter.createdAt.$lt = new Date(dt.dateKeyToUtcMidnight(to).getTime() + 86400000);
  }

  if (search) {
    const rx = new RegExp(escapeRegex(search), 'i');
    filter.$or = [{ exitCode: rx }, { reason: rx }];
  }

  const child = TAB_CHILD[tab];
  const idSets = [];

  if (status) {
    if (!child) {
      if (!EXIT_STATUSES.includes(status)) {
        throw ApiError.badRequest(
          `"${status}" is not an exit status. Expected one of: ${EXIT_STATUSES.join(', ')}.`,
          { code: 'INVALID_STATUS_FILTER' }
        );
      }
      // Explicitly asking for a closed status overrides the default hiding.
      filter.status = status;
    } else {
      if (!child.statuses.includes(status)) {
        throw ApiError.badRequest(
          `"${status}" is not a status on this tab. Expected one of: ${child.statuses.join(', ')}.`,
          { code: 'INVALID_STATUS_FILTER' }
        );
      }
      idSets.push(
        child
          .model()
          .find({ status, ...(child.extra || {}) })
          .select('exitRequest')
          .lean()
      );
    }
  }

  /**
   * The department filter is the EMPLOYEE's department, which lives on a
   * different table, so it is resolved to employee ids first. Doing it as an
   * embedded filter would make PostgREST drop rows after counting them.
   */
  if (department) {
    const staff = await Employee.find({ department }).select('_id').lean();
    if (!staff.length) return { data: [], meta: { page, limit, total: 0, pages: 1 } };
    filter.employee = { $in: staff.map((e) => String(e._id)) };
  }

  if (idSets.length) {
    const sets = await Promise.all(idSets);
    let ids = null;
    for (const rows of sets) {
      const here = new Set(rows.map((r) => String(r.exitRequest?._id || r.exitRequest)));
      ids = ids === null ? here : new Set([...ids].filter((id) => here.has(id)));
    }
    const list = [...(ids || [])];
    // Nothing has such a child row: an empty page, not an unfiltered one.
    if (!list.length) return { data: [], meta: { page, limit, total: 0, pages: 1 } };
    filter._id = { $in: list };
  }

  const [docs, total] = await Promise.all([
    ExitRequest.find(filter)
      .populate('employee', 'employeeId name email department designation')
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    ExitRequest.countDocuments(filter),
  ]);

  const children = await childrenFor(docs.map((d) => d._id));
  const byClearance = groupBy(children.clearances, 'exitRequest');
  const byDoc = groupBy(children.documents, 'exitRequest');
  const bySettle = groupBy(children.settlements, 'exitRequest');

  return {
    data: docs.map((doc) =>
      exitSummary(doc, {
        clearances: byClearance.get(String(doc._id)) || [],
        documents: byDoc.get(String(doc._id)) || [],
        settlements: bySettle.get(String(doc._id)) || [],
      })
    ),
    meta: { page, limit, total, pages: Math.ceil(total / limit) || 1 },
  };
}

/** GET /api/offboarding/requests */
const listRequests = asyncHandler(async (req, res) => {
  const { data, meta } = await fetchExitPage(req.query);
  res.json({ success: true, data, meta });
});

/** GET /api/offboarding/stats — the four KPI tiles and the tab counters. */
const stats = asyncHandler(async (req, res) => {
  const [total, pending, approved, rejected, withdrawn, completed] = await Promise.all([
    ExitRequest.countDocuments({}),
    ExitRequest.countDocuments({ status: 'pending' }),
    ExitRequest.countDocuments({ status: 'approved' }),
    ExitRequest.countDocuments({ status: 'rejected' }),
    ExitRequest.countDocuments({ status: 'withdrawn' }),
    ExitRequest.countDocuments({ status: 'completed' }),
  ]);

  // Tab badges count the EXITS with work outstanding in that phase, not the
  // child rows — "4 clearances pending" across one exit is one job, not four.
  const live = await ExitRequest.find({ status: { $in: ['pending', 'approved'] } })
    .select('_id')
    .lean();
  const liveIds = live.map((d) => String(d._id));

  let openClearance = 0;
  let openRelieving = 0;
  let openExperience = 0;
  let openSettlement = 0;

  if (liveIds.length) {
    const { clearances, documents, settlements } = await childrenFor(liveIds);
    const idOf = (r) => String(r.exitRequest?._id || r.exitRequest);
    openClearance = new Set(
      clearances.filter((c) => ['pending', 'in_progress', 'blocked'].includes(c.status)).map(idOf)
    ).size;
    openRelieving = new Set(
      documents.filter((d) => d.docType === 'relieving_letter' && d.status === 'pending').map(idOf)
    ).size;
    openExperience = new Set(
      documents
        .filter((d) => d.docType === 'experience_letter' && d.status === 'pending')
        .map(idOf)
    ).size;
    openSettlement = new Set(settlements.filter((s) => s.status !== 'paid').map(idOf)).size;
  }

  res.json({
    success: true,
    data: {
      total,
      pending,
      approved,
      rejected,
      withdrawn,
      completed,
      tabs: {
        requests: pending,
        clearance: openClearance,
        relieving: openRelieving,
        experience: openExperience,
        settlement: openSettlement,
      },
    },
  });
});

/** GET /api/offboarding/requests/:id — the full exit file. */
const getRequest = asyncHandler(async (req, res) => {
  const doc = await loadRequest(req.params.id);
  const { children, summaries } = await summariesFor(doc._id);

  res.json({
    success: true,
    data: {
      ...exitSummary(doc.toObject ? doc.toObject() : doc, children),
      clearances: orderClearances(children.clearances),
      documentRows: children.documents,
      settlementRow: children.settlements[0] || null,
      blockers: blockers(doc, doc.stage, summaries),
    },
  });
});

/** Stable, meaningful order: the sign-off sequence, not insertion order. */
function orderClearances(rows) {
  const order = new Map(CLEARANCE_DEPARTMENTS.map((d, i) => [d, i]));
  return [...rows].sort((a, b) => (order.get(a.department) ?? 99) - (order.get(b.department) ?? 99));
}

/** POST /api/offboarding/requests */
const createRequest = asyncHandler(async (req, res) => {
  const body = req.body;

  const employee = await Employee.findById(body.employee)
    .select('employeeId name email department designation isActive')
    .lean();
  if (!employee) {
    throw ApiError.badRequest('That employee does not exist.', { code: 'EMPLOYEE_NOT_FOUND' });
  }
  if (employee.isActive === false) {
    throw ApiError.conflict(
      `${employee.name} is already deactivated, so there is nothing to offboard.`,
      { code: 'EMPLOYEE_INACTIVE' }
    );
  }

  const open = await ExitRequest.findOne({
    employee: employee._id,
    status: { $in: ['pending', 'approved', 'completed'] },
  })
    .select('exitCode status')
    .lean();
  if (open) {
    throw ApiError.conflict(
      `${employee.name} already has an exit on file (${open.exitCode}, ${open.status}).`,
      { code: 'EXIT_ALREADY_OPEN' }
    );
  }

  // Last working day cannot precede the resignation — an exit that ends
  // before it starts is a typo, and it would make the notice maths negative.
  if (
    body.resignationDate &&
    body.lastWorkingDate &&
    body.lastWorkingDate < body.resignationDate
  ) {
    throw ApiError.badRequest('The last working day cannot be before the resignation date.', {
      code: 'DATES_OUT_OF_ORDER',
    });
  }

  const doc = await ExitRequest.create({
    exitCode: await nextExitCode(),
    employee: employee._id,
    exitType: body.exitType,
    reason: body.reason,
    noticePeriodDays: body.noticePeriodDays,
    noticeWaived: body.noticeWaived === true,
    notes: body.notes,
    ...dateKeyPair('resignationDate', body.resignationDate),
    ...dateKeyPair('lastWorkingDate', body.lastWorkingDate),
    createdBy: req.user?._id || null,
  });

  await seedExit(doc._id);

  await audit.record({
    req,
    action: 'offboarding.exit.create',
    entity: 'ExitRequest',
    entityId: doc._id,
    message: `Opened exit ${doc.exitCode} for ${employee.name} (${employee.employeeId})`,
    meta: {
      employeeId: employee.employeeId,
      exitType: doc.exitType,
      lastWorkingDate: doc.lastWorkingDate || null,
    },
  });

  const { children } = await summariesFor(doc._id);
  res.status(201).json({ success: true, data: exitSummary(doc.toObject(), children) });
});

/** PUT /api/offboarding/requests/:id */
const updateRequest = asyncHandler(async (req, res) => {
  const doc = await loadRequest(req.params.id, { populate: false });
  if (doc.status === 'completed') {
    throw ApiError.conflict(
      'This exit is complete. A finished exit is the record of what happened and is not edited.',
      { code: 'EXIT_COMPLETED' }
    );
  }

  const body = req.body;
  const before = { exitType: doc.exitType, lastWorkingDate: doc.lastWorkingDate };

  const resignationDate =
    body.resignationDate !== undefined ? body.resignationDate : doc.resignationDate;
  const lastWorkingDate =
    body.lastWorkingDate !== undefined ? body.lastWorkingDate : doc.lastWorkingDate;
  if (resignationDate && lastWorkingDate && lastWorkingDate < resignationDate) {
    throw ApiError.badRequest('The last working day cannot be before the resignation date.', {
      code: 'DATES_OUT_OF_ORDER',
    });
  }

  for (const key of [
    'exitType',
    'reason',
    'noticePeriodDays',
    'noticeWaived',
    'rehireEligible',
    'exitInterviewDone',
    'exitInterviewNotes',
    'notes',
  ]) {
    if (body[key] !== undefined) doc[key] = body[key];
  }
  assign(doc, dateKeyPair('resignationDate', body.resignationDate));
  assign(doc, dateKeyPair('lastWorkingDate', body.lastWorkingDate));

  await doc.save();

  await audit.record({
    req,
    action: 'offboarding.exit.update',
    entity: 'ExitRequest',
    entityId: doc._id,
    message: `Updated exit ${doc.exitCode}`,
    meta: { before, after: { exitType: doc.exitType, lastWorkingDate: doc.lastWorkingDate } },
  });

  const { children } = await summariesFor(doc._id);
  res.json({ success: true, data: exitSummary(doc.toObject(), children) });
});

/**
 * PATCH /api/offboarding/requests/:id/decision
 *
 * Approving or rejecting the resignation itself. Kept separate from the
 * ordinary field edits above because it is the moment a human takes
 * responsibility, and it is what unlocks the clearance phase.
 */
const decide = asyncHandler(async (req, res) => {
  const doc = await loadRequest(req.params.id, { populate: false });
  const { decision, note } = req.body;

  if (doc.status === 'completed') {
    throw ApiError.conflict('This exit is already complete.', { code: 'EXIT_COMPLETED' });
  }
  if (doc.status === decision) {
    throw ApiError.conflict(`This exit is already ${decision}.`, { code: 'NO_CHANGE' });
  }

  if (decision === 'approved' && !doc.lastWorkingDate && !req.body.lastWorkingDate) {
    throw ApiError.badRequest(
      'Set the last working day before approving — clearance, payroll and the ' +
        'relieving letter all key off it.',
      { code: 'LAST_WORKING_DATE_REQUIRED' }
    );
  }

  if (req.body.lastWorkingDate) {
    assign(doc, dateKeyPair('lastWorkingDate', req.body.lastWorkingDate));
  }

  doc.status = decision;
  doc.decidedBy = req.user?._id || null;
  doc.decidedAt = new Date();
  // The note belongs to the decision, not the employee's own notes field.
  doc.decisionNote = note || '';
  if (decision === 'approved' && doc.stage === 'request') doc.stage = 'clearance';
  await doc.save();

  await audit.record({
    req,
    action: `offboarding.exit.${decision}`,
    entity: 'ExitRequest',
    entityId: doc._id,
    message: `Exit ${doc.exitCode} ${decision}`,
    meta: { note: note || '', lastWorkingDate: doc.lastWorkingDate || null },
  });

  const { children } = await summariesFor(doc._id);
  res.json({ success: true, data: exitSummary(doc.toObject(), children) });
});

/** PATCH /api/offboarding/requests/:id/stage — forward-only, gated. */
const setStage = asyncHandler(async (req, res) => {
  const doc = await loadRequest(req.params.id, { populate: false });
  const { stage, force, note } = req.body;
  if (!stage || stage === doc.stage) {
    throw ApiError.badRequest('Choose a different phase to move to.', { code: 'NO_CHANGE' });
  }
  if (doc.status === 'completed') {
    throw ApiError.conflict('This exit is complete and cannot move phase.', {
      code: 'EXIT_COMPLETED',
    });
  }
  if (stage === 'completed') {
    throw ApiError.badRequest(
      'Finishing an exit revokes the employee\'s access, so it has its own step. ' +
        'Use Complete exit.',
      { code: 'USE_COMPLETE' }
    );
  }

  const fromIndex = EXIT_STAGES.indexOf(doc.stage);
  const toIndex = EXIT_STAGES.indexOf(stage);
  const outstanding = [];

  if (toIndex > fromIndex) {
    const { summaries } = await summariesFor(doc._id);
    // Every phase between here and there must be clear, not just the current
    // one — otherwise a two-step jump skips a gate.
    for (let i = fromIndex; i < toIndex; i += 1) {
      outstanding.push(...blockers(doc, EXIT_STAGES[i], summaries));
    }
    if (outstanding.length && !force) {
      throw ApiError.conflict(
        `Cannot move to ${stage} yet: ${outstanding.join('; ')}.`,
        { code: 'PHASE_INCOMPLETE', details: { blockers: outstanding } }
      );
    }
  }

  const previous = doc.stage;
  doc.stage = stage;
  await doc.save();

  await audit.record({
    req,
    action: 'offboarding.exit.stage',
    entity: 'ExitRequest',
    entityId: doc._id,
    message: `Exit ${doc.exitCode} moved from ${previous} to ${stage}`,
    meta: {
      from: previous,
      to: stage,
      forced: Boolean(outstanding.length && force),
      // Name what was overridden, so a forced move is reviewable later.
      overrode: outstanding,
      note: note || '',
    },
  });

  const { children } = await summariesFor(doc._id);
  res.json({ success: true, data: exitSummary(doc.toObject(), children) });
});

/**
 * POST /api/offboarding/requests/:id/complete
 *
 * The irreversible step, and the mirror of onboarding's `convert`.
 *
 * It deactivates the employee AND stamps `tokensValidFrom` on their login, so
 * any access token they are already carrying stops working immediately.
 * Flipping `is_active` alone would leave a signed JWT valid until it expired
 * — up to twelve hours of an ex-employee still being able to call the API.
 */
const complete = asyncHandler(async (req, res) => {
  const doc = await loadRequest(req.params.id, { populate: false });
  const { force, note } = req.body;

  if (doc.status === 'completed') {
    throw ApiError.conflict('This exit is already complete.', { code: 'EXIT_COMPLETED' });
  }
  if (doc.status !== 'approved') {
    throw ApiError.conflict(
      `An exit must be approved before it can be completed; this one is ${doc.status}.`,
      { code: 'NOT_APPROVED' }
    );
  }

  const { summaries } = await summariesFor(doc._id);
  const outstanding = [];
  for (const stage of ['clearance', 'documents', 'settlement']) {
    outstanding.push(...blockers(doc, stage, summaries));
  }
  if (outstanding.length && !force) {
    throw ApiError.conflict(
      `This exit is not finished: ${outstanding.join('; ')}.`,
      { code: 'EXIT_INCOMPLETE', details: { blockers: outstanding } }
    );
  }

  const employee = await Employee.findById(
    doc.employee?._id ? doc.employee._id : doc.employee
  ).select('employeeId name user isActive');
  if (!employee) {
    throw ApiError.conflict('The employee on this exit no longer exists.', {
      code: 'EMPLOYEE_MISSING',
    });
  }

  employee.isActive = false;
  await employee.save();

  // Not every employee has a portal login; those who do lose it here.
  let loginRevoked = false;
  const userId = employee.user?._id ? employee.user._id : employee.user;
  if (userId) {
    const account = await User.findById(userId).select('name email isActive tokensValidFrom');
    if (account) {
      account.isActive = false;
      account.tokensValidFrom = new Date();
      await account.save();
      loginRevoked = true;
    }
  }

  doc.status = 'completed';
  doc.stage = 'completed';
  doc.completedAt = new Date();
  await doc.save();

  await audit.record({
    req,
    action: 'offboarding.exit.complete',
    entity: 'ExitRequest',
    entityId: doc._id,
    message:
      `Exit ${doc.exitCode} completed for ${employee.name} (${employee.employeeId}); ` +
      `employee deactivated${loginRevoked ? ' and login revoked' : ''}`,
    meta: {
      employeeId: employee.employeeId,
      loginRevoked,
      forced: Boolean(outstanding.length && force),
      overrode: outstanding,
      note: note || '',
      settlementNet: summaries.settlement.net,
    },
  });

  const { children } = await summariesFor(doc._id);
  res.json({
    success: true,
    data: {
      ...exitSummary(doc.toObject(), children),
      loginRevoked,
      message: `${employee.name} has been offboarded and their access revoked.`,
    },
  });
});

/** DELETE /api/offboarding/requests/:id — super admin only. */
const removeRequest = asyncHandler(async (req, res) => {
  const doc = await loadRequest(req.params.id, { populate: false });
  if (doc.status === 'completed') {
    throw ApiError.conflict(
      'A completed exit is the record of how someone left and cannot be deleted.',
      { code: 'EXIT_COMPLETED' }
    );
  }

  const files = await ExitDocument.find({ exitRequest: doc._id })
    .select('fileKey docType')
    .lean();

  await audit.record({
    req,
    action: 'offboarding.exit.delete',
    entity: 'ExitRequest',
    entityId: doc._id,
    message: `Deleted exit ${doc.exitCode}`,
    meta: {
      snapshot: { exitCode: doc.exitCode, status: doc.status, stage: doc.stage },
      documents: files.map((f) => f.docType),
    },
  });

  // Child rows go with the parent through `on delete cascade`; stored bytes
  // do not, so they are removed explicitly and best-effort.
  for (const file of files) {
    if (!file.fileKey) continue;
    // eslint-disable-next-line no-await-in-loop
    await storage.remove(file.fileKey).catch((err) => {
      console.error('[offboarding] could not delete stored file', file.fileKey, err.message);
    });
  }

  await ExitRequest.findByIdAndDelete(doc._id);
  res.json({ success: true, data: { message: `Exit ${doc.exitCode} removed.` } });
});

// ── clearance ────────────────────────────────────────────────────────────

/** PUT /api/offboarding/requests/:id/clearances/:department */
const setClearance = asyncHandler(async (req, res) => {
  const doc = await loadRequest(req.params.id, { populate: false });
  if (doc.status === 'completed') {
    throw ApiError.conflict('This exit is complete; its clearances are final.', {
      code: 'EXIT_COMPLETED',
    });
  }

  const row = await ensureChild(
    ExitClearance,
    { exitRequest: doc._id, department: req.params.department },
    {}
  );

  const body = req.body;
  const previous = row.status;

  // Clearing while money is still owed is the contradiction this module
  // exists to prevent: "cleared" is the statement that nothing is left.
  const dues = body.duesAmount !== undefined ? body.duesAmount : num(row.duesAmount);
  if (body.status === 'cleared' && dues > 0) {
    throw ApiError.badRequest(
      `This department still records ${dues} in dues. Recover it, move it into the ` +
        'settlement, or set the amount to zero before clearing.',
      { code: 'DUES_OUTSTANDING' }
    );
  }

  row.status = body.status;
  if (body.duesAmount !== undefined) row.duesAmount = body.duesAmount;
  if (body.assetsPending !== undefined) row.assetsPending = body.assetsPending;
  if (body.remarks !== undefined) row.remarks = body.remarks;

  if (body.status === 'cleared' || body.status === 'not_applicable') {
    row.clearedBy = req.user?._id || null;
    row.clearedAt = new Date();
  } else {
    // Moving back out of cleared drops the sign-off: the old one no longer
    // describes the row's state and leaving it is worse than leaving it blank.
    row.clearedBy = null;
    row.clearedAt = null;
  }
  await row.save();

  if (doc.stage === 'request' && doc.status === 'approved') {
    doc.stage = 'clearance';
    await doc.save();
  }

  await audit.record({
    req,
    action: 'offboarding.clearance.set',
    entity: 'ExitClearance',
    entityId: row._id,
    message: `${req.params.department} clearance for ${doc.exitCode}: ${previous} -> ${row.status}`,
    meta: {
      exitCode: doc.exitCode,
      department: req.params.department,
      from: previous,
      to: row.status,
      duesAmount: num(row.duesAmount),
    },
  });

  const { children, summaries } = await summariesFor(doc._id);
  res.json({
    success: true,
    data: {
      ...exitSummary(doc.toObject(), children),
      clearances: orderClearances(children.clearances),
      blockers: blockers(doc, doc.stage, summaries),
    },
  });
});

// ── documents ────────────────────────────────────────────────────────────

/** PUT /api/offboarding/requests/:id/documents/:docType — issue or revoke. */
const setDocument = asyncHandler(async (req, res) => {
  const doc = await loadRequest(req.params.id, { populate: false });
  if (doc.status === 'completed') {
    throw ApiError.conflict('This exit is complete; its letters are final.', {
      code: 'EXIT_COMPLETED',
    });
  }

  const { docType } = req.params;
  const body = req.body;
  const row = await ensureChild(ExitDocument, { exitRequest: doc._id, docType }, {});
  const previous = row.status;

  /**
   * The central rule of this module. A relieving letter states that the
   * person left with nothing outstanding; issuing one while a department has
   * them blocked would make the company's own letter untrue. Experience
   * letters only attest to service, so they are not gated.
   */
  if (body.status === 'issued' && docType === 'relieving_letter') {
    const { summaries } = await summariesFor(doc._id);
    if (!summaries.clearance.complete) {
      const why = summaries.clearance.blocked
        ? `blocked by ${summaries.clearance.blockedBy.join(', ')}`
        : `${summaries.clearance.outstanding} department(s) have not signed off`;
      throw ApiError.conflict(
        `A relieving letter cannot be issued while no-dues clearance is incomplete (${why}).`,
        { code: 'CLEARANCE_INCOMPLETE' }
      );
    }
  }

  if (body.status === 'revoked' && !((body.revokeReason || '').trim())) {
    throw ApiError.badRequest('Say why the letter is being revoked.', {
      code: 'REVOKE_REASON_REQUIRED',
    });
  }

  row.status = body.status;
  if (body.referenceNo !== undefined) row.referenceNo = body.referenceNo;
  if (body.notes !== undefined) row.notes = body.notes;

  if (body.status === 'issued') {
    assign(row, dateKeyPair('issuedOn', body.issuedOn || dt.dateKey(new Date())));
    row.issuedBy = req.user?._id || null;
    row.revokedAt = null;
    row.revokeReason = '';
  } else if (body.status === 'revoked') {
    row.revokedAt = new Date();
    row.revokeReason = body.revokeReason;
  }
  await row.save();

  await audit.record({
    req,
    action: `offboarding.document.${body.status}`,
    entity: 'ExitDocument',
    entityId: row._id,
    message: `${docType} for ${doc.exitCode}: ${previous} -> ${row.status}`,
    meta: {
      exitCode: doc.exitCode,
      docType,
      from: previous,
      to: row.status,
      referenceNo: row.referenceNo || '',
      revokeReason: row.revokeReason || '',
    },
  });

  const { children, summaries } = await summariesFor(doc._id);
  res.json({
    success: true,
    data: {
      ...exitSummary(doc.toObject(), children),
      documentRows: children.documents,
      blockers: blockers(doc, doc.stage, summaries),
    },
  });
});

/** POST /api/offboarding/requests/:id/documents — attach the signed PDF. */
const uploadDocument = asyncHandler(async (req, res) => {
  if (!req.file) throw ApiError.badRequest('Attach a file.', { code: 'FILE_REQUIRED' });

  const doc = await loadRequest(req.params.id, { populate: false });
  const { docType, referenceNo, issuedOn } = req.body;

  const stored = await storage.saveDocument(req.file);
  const row = await ensureChild(ExitDocument, { exitRequest: doc._id, docType }, {});

  // Replacing an attachment leaves the old bytes orphaned otherwise.
  const previousKey = row.fileKey;

  row.fileKey = stored.key;
  row.fileUrl = stored.url;
  row.mime = req.file.mimetype || '';
  row.sizeBytes = req.file.size || 0;
  row.uploadedBy = req.user?._id || null;
  if (referenceNo) row.referenceNo = referenceNo;
  if (issuedOn) assign(row, dateKeyPair('issuedOn', issuedOn));
  await row.save();

  if (previousKey && previousKey !== stored.key) {
    await storage.remove(previousKey).catch((err) => {
      console.error('[offboarding] could not delete replaced file', previousKey, err.message);
    });
  }

  await audit.record({
    req,
    action: 'offboarding.document.upload',
    entity: 'ExitDocument',
    entityId: row._id,
    message: `Attached ${docType} to ${doc.exitCode}`,
    meta: { exitCode: doc.exitCode, docType, sizeBytes: row.sizeBytes, mime: row.mime },
  });

  const { children } = await summariesFor(doc._id);
  res.status(201).json({
    success: true,
    data: { ...exitSummary(doc.toObject(), children), documentRows: children.documents },
  });
});

// ── settlement ───────────────────────────────────────────────────────────

/** PUT /api/offboarding/requests/:id/settlement */
const setSettlement = asyncHandler(async (req, res) => {
  const doc = await loadRequest(req.params.id, { populate: false });
  if (doc.status === 'completed') {
    throw ApiError.conflict('This exit is complete; its settlement is final.', {
      code: 'EXIT_COMPLETED',
    });
  }

  const row = await ensureChild(ExitSettlement, { exitRequest: doc._id }, {});
  const body = req.body;
  const previous = { status: row.status, net: money2(row.netAmount) };

  for (const key of [
    'pendingSalary',
    'leaveEncashment',
    'bonus',
    'gratuity',
    'otherEarnings',
    'noticeRecovery',
    'assetRecovery',
    'advanceRecovery',
    'otherDeductions',
    'paymentReference',
    'remarks',
  ]) {
    if (body[key] !== undefined) row[key] = body[key];
  }
  assign(row, dateKeyPair('payableOn', body.payableOn));
  assign(row, dateKeyPair('paidOn', body.paidOn));

  if (body.status !== undefined) {
    // Marking it paid without a reference leaves nothing to reconcile against.
    const reference = body.paymentReference ?? row.paymentReference;
    if (body.status === 'paid' && !String(reference || '').trim()) {
      throw ApiError.badRequest(
        'Record the payment reference (UTR, cheque or voucher number) before marking it paid.',
        { code: 'PAYMENT_REFERENCE_REQUIRED' }
      );
    }
    if (body.status === 'paid' && !row.paidOn && !body.paidOn) {
      assign(row, dateKeyPair('paidOn', dt.dateKey(new Date())));
    }
    row.status = body.status;
    if (body.status === 'computed') {
      row.computedBy = req.user?._id || null;
      row.computedAt = new Date();
    }
    if (body.status === 'approved') {
      row.approvedBy = req.user?._id || null;
      row.approvedAt = new Date();
    }
  }

  await row.save();

  await audit.record({
    req,
    action: 'offboarding.settlement.set',
    entity: 'ExitSettlement',
    entityId: row._id,
    message: `Settlement for ${doc.exitCode}: ${previous.status} -> ${row.status}`,
    meta: {
      exitCode: doc.exitCode,
      from: previous,
      // Read back from the generated columns, never recomputed here.
      to: {
        status: row.status,
        gross: money2(row.grossAmount),
        deductions: money2(row.totalDeductions),
        net: money2(row.netAmount),
      },
    },
  });

  const { children, summaries } = await summariesFor(doc._id);
  res.json({
    success: true,
    data: {
      ...exitSummary(doc.toObject(), children),
      settlementRow: children.settlements[0] || null,
      blockers: blockers(doc, doc.stage, summaries),
    },
  });
});

/**
 * POST /api/offboarding/requests/:id/settlement/pull-dues
 *
 * Copies the dues the departments recorded into the asset-recovery line. It
 * is an explicit action rather than something that happens silently, because
 * it changes what the employee is paid and somebody should own that.
 */
const pullDues = asyncHandler(async (req, res) => {
  const doc = await loadRequest(req.params.id, { populate: false });
  if (doc.status === 'completed') {
    throw ApiError.conflict('This exit is complete; its settlement is final.', {
      code: 'EXIT_COMPLETED',
    });
  }

  const clearances = await ExitClearance.find({ exitRequest: doc._id }).lean();
  const dues = money2(
    clearances
      .filter((r) => r.status !== 'cleared')
      .reduce((sum, r) => sum + num(r.duesAmount), 0)
  );

  const row = await ensureChild(ExitSettlement, { exitRequest: doc._id }, {});
  const before = money2(row.assetRecovery);
  row.assetRecovery = dues;
  await row.save();

  await audit.record({
    req,
    action: 'offboarding.settlement.pull_dues',
    entity: 'ExitSettlement',
    entityId: row._id,
    message: `Pulled ${dues} of recorded dues into the settlement for ${doc.exitCode}`,
    meta: {
      exitCode: doc.exitCode,
      assetRecoveryBefore: before,
      assetRecoveryAfter: dues,
      sources: clearances
        .filter((r) => r.status !== 'cleared' && num(r.duesAmount) > 0)
        .map((r) => ({ department: r.department, dues: num(r.duesAmount) })),
    },
  });

  const { children, summaries } = await summariesFor(doc._id);
  res.json({
    success: true,
    data: {
      ...exitSummary(doc.toObject(), children),
      settlementRow: children.settlements[0] || null,
      blockers: blockers(doc, doc.stage, summaries),
    },
  });
});

/** POST /api/offboarding/requests/:id/reset-checklist */
const reseed = asyncHandler(async (req, res) => {
  const doc = await loadRequest(req.params.id, { populate: false });
  await seedExit(doc._id);
  const { children } = await summariesFor(doc._id);
  res.json({
    success: true,
    data: {
      ...exitSummary(doc.toObject(), children),
      clearances: orderClearances(children.clearances),
      documentRows: children.documents,
      settlementRow: children.settlements[0] || null,
    },
  });
});

// ── export ───────────────────────────────────────────────────────────────

/**
 * GET /api/offboarding/requests.csv
 *
 * Same filters as the list, but every matching row rather than the current
 * page — an export of page 1 of 7 is a trap.
 */
const exportCsv = asyncHandler(async (req, res) => {
  const rows = [];
  // 50 x 200 is a 10,000-row ceiling; past that the export is the wrong tool.
  for (let page = 1; page <= 50; page += 1) {
    // eslint-disable-next-line no-await-in-loop
    const payload = await fetchExitPage({ ...req.query, page, limit: 200 });
    rows.push(...payload.data);
    if (page >= payload.meta.pages) break;
  }

  const header = [
    'Exit ID',
    'Employee ID',
    'Employee',
    'Department',
    'Designation',
    'Exit Type',
    'Status',
    'Phase',
    'Resignation Date',
    'Last Working Date',
    'Notice Days',
    'Notice Waived',
    'Clearances Cleared',
    'Clearances Outstanding',
    'Clearances Blocked',
    'Dues Outstanding',
    'Relieving Letter',
    'Experience Letter',
    'Settlement Status',
    'Gross',
    'Deductions',
    'Net Payable',
    'Payment Reference',
    'Rehire Eligible',
    'Opened On',
  ];

  // Prefix anything a spreadsheet would evaluate, so an employee name of
  // "=cmd|..." cannot become a CSV-injection payload. Same rule as the
  // attendance report and the onboarding export.
  const cell = (v) => {
    const s = String(v ?? '');
    const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
    return `"${safe.replace(/"/g, '""')}"`;
  };

  const statusOf = (r, type) => {
    const row = (r.documentRows || []).find((d) => d.docType === type);
    return row ? row.status : (r.documents.issuedTypes.includes(type) ? 'issued' : 'pending');
  };

  const lines = [header.map(cell).join(',')];
  for (const r of rows) {
    lines.push(
      [
        r.exitCode,
        r.employee?.employeeId || '',
        r.employee?.name || '',
        r.employee?.department || '',
        r.employee?.designation || '',
        r.exitType,
        r.status,
        r.stage,
        r.resignationDate || '',
        r.lastWorkingDate || '',
        r.noticePeriodDays,
        r.noticeWaived ? 'yes' : 'no',
        r.clearance.cleared,
        r.clearance.outstanding,
        r.clearance.blocked,
        r.clearance.duesOutstanding,
        statusOf(r, 'relieving_letter'),
        statusOf(r, 'experience_letter'),
        r.settlement.status,
        r.settlement.gross,
        r.settlement.deductions,
        r.settlement.net,
        r.settlement.paymentReference || '',
        r.rehireEligible === null || r.rehireEligible === undefined
          ? 'not decided'
          : r.rehireEligible
            ? 'yes'
            : 'no',
        new Date(r.createdAt).toISOString().slice(0, 10),
      ]
        .map(cell)
        .join(',')
    );
  }

  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="offboarding-${req.query.tab}-${dt.dateKey(new Date())}.csv"`
  );
  res.send(`﻿${lines.join('\r\n')}\r\n`);
});

module.exports = {
  schemas: {
    createSchema,
    updateSchema,
    listSchema,
    decideSchema,
    stageSchema,
    clearanceSchema,
    documentSchema,
    uploadSchema,
    settlementSchema,
    completeSchema,
    clearanceParam,
    docTypeParam,
  },
  constants: {
    EXIT_TYPES,
    EXIT_STATUSES,
    EXIT_STAGES,
    CLEARANCE_DEPARTMENTS,
    CLEARANCE_STATUSES,
    DOC_TYPES,
    DOC_STATUSES,
    SETTLEMENT_STATUSES,
    REQUIRED_DOCS,
    SEED_CLEARANCES,
    SEED_DOCUMENTS,
  },
  /**
   * The pure rollup functions, exported for scripts/supabase-contract-test.js.
   * They hold the judgements this module turns on — when a set of clearances
   * is genuinely complete, when a letter counts as delivered, and whether the
   * settlement covers the recorded dues — and each is worth asserting
   * directly rather than only through an HTTP round trip.
   */
  internals: { clearanceSummary, documentSummary, settlementSummary, blockers, progressFor },
  listRequests,
  stats,
  getRequest,
  createRequest,
  updateRequest,
  decide,
  setStage,
  complete,
  removeRequest,
  setClearance,
  setDocument,
  uploadDocument,
  setSettlement,
  pullDues,
  reseed,
  exportCsv,
};
