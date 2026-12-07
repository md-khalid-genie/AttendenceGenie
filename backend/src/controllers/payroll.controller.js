'use strict';

const crypto = require('crypto');
const { z } = require('zod');
const {
  SalaryStructure,
  PayrollRun,
  Payslip,
  DistributionLog,
  ExitSettlement,
  Employee,
  Attendance,
  Holiday,
  Shift,
} = require('../models');
const { fields } = require('../middleware/validate');
const ApiError = require('../utils/ApiError');
const asyncHandler = require('../utils/asyncHandler');
const dt = require('../utils/datetime');
const audit = require('../services/audit.service');
const email = require('../services/email.service');
const config = require('../config/env');

/**
 * Payroll: what someone is contracted to be paid, what they were actually
 * paid this month, and whether the slip reached them.
 *
 * Five screens, four tables (009_payroll.sql):
 *
 *   dashboard   the month at a glance, with no table of its own
 *   structures  salary_structures — the contract
 *   runs        payroll_runs — one month's processing
 *   payslips    payslips — one person's month
 *   logs        payroll_distribution_logs — every delivery attempt
 *
 * Three decisions run through the whole file and are worth stating plainly,
 * because each is a place where a reasonable alternative would be wrong:
 *
 * 1. NOTHING HERE COMPUTES A TOTAL. Gross, deductions and net are generated
 *    columns. This module writes components and reads what Postgres derived.
 *    A payslip whose net disagrees with its own lines is not a bug the tests
 *    would have to catch — it cannot be stored.
 *
 * 2. A MISSING ATTENDANCE RECORD IS NOT AN ABSENCE. Loss of pay is counted
 *    only from days explicitly marked `absent` (one day) or `half_day`
 *    (half). A working day with no record at all is counted separately as an
 *    `unmarked` day and shown to the admin. Treating a gap in data as a
 *    deduction would turn a forgotten punch into a smaller salary, silently.
 *
 * 3. PAY IN FULL, THEN DEDUCT. Earnings carry the structure's full monthly
 *    components and loss of pay is taken as its own deduction line, rather
 *    than by shrinking the components. A payslip should be readable as
 *    "you earned this, we withheld that", not as a set of numbers that
 *    quietly do not match the contract.
 */

const objectId = (message) => z.string().regex(/^[a-f\d]{24}$/i, message);

/**
 * `z.coerce.boolean()` alone turns the STRING 'false' into true, because
 * every non-empty string is truthy. Same guard as onboarding and offboarding.
 */
const flag = z.preprocess((v) => {
  if (v === 'false' || v === '0' || v === false) return false;
  if (v === 'true' || v === '1' || v === true) return true;
  return v;
}, z.coerce.boolean().optional());

/** A money field: never negative, never absurd, never NaN. */
const money = z.coerce
  .number()
  .min(0, 'Amount cannot be negative')
  .max(99999999.99, 'Amount is larger than this field allows')
  .refine((n) => Number.isFinite(n), 'Enter a valid amount');

/** A day count. Half-days are real, so this is not an integer. */
const days = z.coerce
  .number()
  .min(0, 'Days cannot be negative')
  .max(366, 'That is more days than a period can hold')
  .refine((n) => Number.isFinite(n), 'Enter a valid number of days');

const STRUCTURE_STATUSES = ['draft', 'active', 'superseded', 'archived'];
const PAY_FREQUENCIES = ['monthly', 'semi_monthly', 'weekly'];
const RUN_STATUSES = ['draft', 'processing', 'review', 'approved', 'paid', 'cancelled'];
const PAYSLIP_STATUSES = ['draft', 'finalized', 'paid', 'on_hold'];
const PAYMENT_MODES = ['bank_transfer', 'cash', 'cheque', 'upi'];
const CHANNELS = ['email', 'sms', 'whatsapp', 'download', 'portal'];
const LOG_STATUSES = ['pending', 'sent', 'failed', 'skipped'];

/**
 * The run's status machine. A run only ever moves along this path, with one
 * exception: it can be cancelled from anywhere except `paid`, because once
 * the money has left the building there is nothing left to cancel.
 */
const RUN_FLOW = {
  draft: ['processing', 'cancelled'],
  processing: ['review', 'draft', 'cancelled'],
  review: ['approved', 'processing', 'cancelled'],
  approved: ['paid', 'review', 'cancelled'],
  paid: [],
  cancelled: [],
};

/** Component columns, in the order a payslip reads. */
const EARNING_FIELDS = [
  'basic',
  'hra',
  'conveyance',
  'medical',
  'specialAllowance',
  'otherAllowance',
  'overtime',
  'bonus',
  'arrears',
  'reimbursements',
];

const DEDUCTION_FIELDS = [
  'pfEmployee',
  'esiEmployee',
  'professionalTax',
  'incomeTax',
  'loanRecovery',
  'lopDeduction',
  'otherDeduction',
];

/** The six the structure contributes directly, before extras and recoveries. */
const STRUCTURE_EARNINGS = [
  'basic',
  'hra',
  'conveyance',
  'medical',
  'specialAllowance',
  'otherAllowance',
];

const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

// ── validation ───────────────────────────────────────────────────────────

const componentShape = {
  basic: money.optional(),
  hra: money.optional(),
  conveyance: money.optional(),
  medical: money.optional(),
  specialAllowance: money.optional(),
  otherAllowance: money.optional(),
  pfEmployee: money.optional(),
  esiEmployee: money.optional(),
  professionalTax: money.optional(),
  incomeTax: money.optional(),
  otherDeduction: money.optional(),
  pfEmployer: money.optional(),
  esiEmployer: money.optional(),
};

const createStructureSchema = z.object({
  employee: objectId('Choose the employee this salary belongs to'),
  effectiveFrom: fields.dateKey,
  // A structure can be created already live, which is what you want for the
  // first one an employee ever has.
  status: z.enum(['draft', 'active']).default('draft'),
  currency: z.string().trim().max(8).default('INR'),
  payFrequency: z.enum(PAY_FREQUENCIES).default('monthly'),
  notes: z.string().trim().max(2000).default(''),
  ...componentShape,
});

const updateStructureSchema = z.object({
  effectiveFrom: fields.dateKey.optional(),
  effectiveTo: fields.dateKey.optional(),
  currency: z.string().trim().max(8).optional(),
  payFrequency: z.enum(PAY_FREQUENCIES).optional(),
  notes: z.string().trim().max(2000).optional(),
  ...componentShape,
});

const structureStatusSchema = z.object({
  status: z.enum(STRUCTURE_STATUSES, {
    errorMap: () => ({ message: `Status must be one of: ${STRUCTURE_STATUSES.join(', ')}` }),
  }),
  note: z.string().trim().max(1000).optional(),
});

const structureListSchema = z.object({
  status: z.string().trim().max(40).optional(),
  department: z.string().trim().max(80).optional(),
  employee: objectId('Must be a valid id').optional(),
  search: z.string().trim().max(120).optional(),
  includeInactive: flag,
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(200).default(25),
});

const createRunSchema = z.object({
  periodMonth: z.coerce.number().int().min(1).max(12),
  periodYear: z.coerce.number().int().min(2000).max(2100),
  label: z.string().trim().max(120).default(''),
  payDate: fields.dateKey.optional(),
  paymentMode: z.enum(PAYMENT_MODES).default('bank_transfer'),
  currency: z.string().trim().max(8).default('INR'),
  notes: z.string().trim().max(2000).default(''),
});

const updateRunSchema = z.object({
  label: z.string().trim().max(120).optional(),
  payDate: fields.dateKey.optional(),
  paymentMode: z.enum(PAYMENT_MODES).optional(),
  notes: z.string().trim().max(2000).optional(),
});

const runStatusSchema = z.object({
  status: z.enum(RUN_STATUSES, {
    errorMap: () => ({ message: `Status must be one of: ${RUN_STATUSES.join(', ')}` }),
  }),
  // Finish a step with items still outstanding. Named in the audit entry.
  force: flag,
  reason: z.string().trim().max(1000).optional(),
  payDate: fields.dateKey.optional(),
  paymentReference: z.string().trim().max(120).optional(),
});

const generateSchema = z.object({
  // Limit the run to named employees. Absent means everyone with an active
  // structure, which is the usual case.
  employees: z.array(objectId('Must be a valid id')).max(500).optional(),
  // Recompute payslips that were already adjusted by hand. Off by default:
  // regenerating must not quietly discard an admin's corrections.
  overwriteAdjusted: flag,
});

const runListSchema = z.object({
  status: z.string().trim().max(40).optional(),
  periodYear: z.coerce.number().int().min(2000).max(2100).optional(),
  periodMonth: z.coerce.number().int().min(1).max(12).optional(),
  search: z.string().trim().max(120).optional(),
  includeCancelled: flag,
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(200).default(25),
});

const payslipListSchema = z.object({
  run: objectId('Must be a valid id').optional(),
  employee: objectId('Must be a valid id').optional(),
  status: z.string().trim().max(40).optional(),
  distributionStatus: z.enum(['not_sent', 'sent', 'failed', 'skipped']).optional(),
  department: z.string().trim().max(80).optional(),
  periodYear: z.coerce.number().int().min(2000).max(2100).optional(),
  periodMonth: z.coerce.number().int().min(1).max(12).optional(),
  search: z.string().trim().max(120).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(200).default(25),
});

const updatePayslipSchema = z.object({
  workingDays: days.optional(),
  paidDays: days.optional(),
  lopDays: days.optional(),
  basic: money.optional(),
  hra: money.optional(),
  conveyance: money.optional(),
  medical: money.optional(),
  specialAllowance: money.optional(),
  otherAllowance: money.optional(),
  overtime: money.optional(),
  bonus: money.optional(),
  arrears: money.optional(),
  reimbursements: money.optional(),
  pfEmployee: money.optional(),
  esiEmployee: money.optional(),
  professionalTax: money.optional(),
  incomeTax: money.optional(),
  loanRecovery: money.optional(),
  lopDeduction: money.optional(),
  otherDeduction: money.optional(),
  pfEmployer: money.optional(),
  esiEmployer: money.optional(),
  remarks: z.string().trim().max(2000).optional(),
});

const payslipStatusSchema = z.object({
  status: z.enum(PAYSLIP_STATUSES, {
    errorMap: () => ({ message: `Status must be one of: ${PAYSLIP_STATUSES.join(', ')}` }),
  }),
  paymentMode: z.enum(PAYMENT_MODES).optional(),
  paymentReference: z.string().trim().max(120).optional(),
  paidOn: fields.dateKey.optional(),
  remarks: z.string().trim().max(2000).optional(),
});

const distributeSchema = z.object({
  channel: z.enum(CHANNELS).default('email'),
  // Send to people who already received it. Off by default, so a retry after
  // three failures out of forty does not mail the other thirty-seven twice.
  resend: flag,
});

const logListSchema = z.object({
  run: objectId('Must be a valid id').optional(),
  payslip: objectId('Must be a valid id').optional(),
  status: z.enum(LOG_STATUSES).optional(),
  channel: z.enum(CHANNELS).optional(),
  search: z.string().trim().max(120).optional(),
  from: fields.dateKey.optional(),
  to: fields.dateKey.optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(200).default(25),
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

const periodLabel = (month, year) => `${MONTH_NAMES[month - 1] || month} ${year}`;
const periodKey = (month, year) => `${year}-${String(month).padStart(2, '0')}`;

/** Unique, human-readable handles. Retries rather than failing on collision. */
async function nextCode(Model, field, prefix) {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no I/O/0/1
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const bytes = crypto.randomBytes(6);
    const code = `${prefix}-${[...bytes].map((b) => alphabet[b % alphabet.length]).join('')}`;
    // eslint-disable-next-line no-await-in-loop
    const taken = await Model.findOne({ [field]: code }).select('_id').lean();
    if (!taken) return code;
  }
  throw ApiError.conflict('Could not allocate a code. Try again.', { code: 'CODE_EXHAUSTED' });
}

/** PS-202612-XXXXX. The period is in the number because that is how it is cited. */
async function nextPayslipNo(month, year) {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const stamp = `${year}${String(month).padStart(2, '0')}`;
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const bytes = crypto.randomBytes(5);
    const no = `PS-${stamp}-${[...bytes].map((b) => alphabet[b % alphabet.length]).join('')}`;
    // eslint-disable-next-line no-await-in-loop
    const taken = await Payslip.findOne({ payslipNo: no }).select('_id').lean();
    if (!taken) return no;
  }
  throw ApiError.conflict('Could not allocate a payslip number. Try again.', {
    code: 'CODE_EXHAUSTED',
  });
}

/** `dateKey` plus its timestamptz twin, which the tables keep in step. */
function dateKeyPair(field, key) {
  if (key === undefined) return {};
  if (key === '' || key === null) return { [field]: null, [`${field}At`]: null };
  return { [field]: key, [`${field}At`]: dt.dateKeyToUtcMidnight(key) };
}

/** Copy only the keys actually present, so `undefined` never clears a column. */
function assign(doc, patch) {
  for (const [k, v] of Object.entries(patch)) if (v !== undefined) doc[k] = v;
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

/** First and last day key of a payroll period. */
function periodBounds(month, year) {
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return {
    start: `${year}-${String(month).padStart(2, '0')}-01`,
    end: `${year}-${String(month).padStart(2, '0')}-${String(last).padStart(2, '0')}`,
    calendarDays: last,
  };
}

/**
 * The attendance rollup behind one payslip. The single most consequential
 * function in this file, because it is the only place where something an
 * employee did or did not do turns into money.
 *
 *   workingDays   calendar days in the period, minus the employee's weekly
 *                 offs and minus holidays that apply to their office
 *   lopDays       days explicitly marked `absent`, plus half a day for each
 *                 `half_day`. NOTHING ELSE.
 *   unmarkedDays  working days with no attendance row at all — surfaced so
 *                 an admin can chase them, never deducted (see the file
 *                 header, point 2)
 *   paidDays      workingDays - lopDays
 *
 * `on_leave` is paid. If a leave was unpaid, the day is marked `absent` by
 * the leave flow; inventing a second opinion about it here would mean two
 * parts of the system disagreeing about whether someone was paid.
 */
function attendanceDays({ dayKeys, weeklyOffs, holidayKeys, byDate }) {
  const offs = new Set(weeklyOffs);
  const holidays = new Set(holidayKeys);

  let workingDays = 0;
  let lopDays = 0;
  let unmarkedDays = 0;
  const counts = { present: 0, late: 0, half_day: 0, absent: 0, on_leave: 0 };

  for (const key of dayKeys) {
    const row = byDate.get(key);
    if (row && row.status in counts) counts[row.status] += 1;

    if (offs.has(dt.dayOfWeek(key)) || holidays.has(key)) continue;
    workingDays += 1;

    if (!row) {
      unmarkedDays += 1;
      continue;
    }
    if (row.status === 'absent') lopDays += 1;
    else if (row.status === 'half_day') lopDays += 0.5;
  }

  return {
    workingDays,
    lopDays: money2(lopDays),
    unmarkedDays,
    paidDays: money2(Math.max(0, workingDays - lopDays)),
    counts,
  };
}

/**
 * The per-day rate used for loss of pay: the full monthly gross divided by
 * the working days in that month, not by 30. A February absence costs more
 * than an August one because February has fewer working days to spread the
 * salary across, which is what "a day's pay" actually means.
 */
function lopDeductionFor(grossMonthly, lopDays, workingDays) {
  if (!workingDays || !lopDays) return 0;
  return money2((num(grossMonthly) * num(lopDays)) / workingDays);
}

/**
 * The run totals, recomputed from its payslips.
 *
 * `payroll_runs` caches these four numbers so a list of runs does not have to
 * read every payslip of every row. This is the ONLY function that writes
 * them, and it is called after every operation that could move them — which
 * is what keeps the cache from becoming a second, disagreeing answer.
 */
async function recalcRun(runId) {
  const slips = await Payslip.find({ payrollRun: runId })
    .select('grossEarnings totalDeductions netPay')
    .lean();

  const totals = slips.reduce(
    (acc, s) => ({
      gross: acc.gross + num(s.grossEarnings),
      deductions: acc.deductions + num(s.totalDeductions),
      net: acc.net + num(s.netPay),
    }),
    { gross: 0, deductions: 0, net: 0 }
  );

  const run = await PayrollRun.findById(runId);
  if (!run) return null;
  run.employeeCount = slips.length;
  run.totalGross = money2(totals.gross);
  run.totalDeductions = money2(totals.deductions);
  run.totalNet = money2(totals.net);
  await run.save();
  return run;
}

async function loadRun(id, { populate = true } = {}) {
  const query = PayrollRun.findById(id);
  if (populate) {
    query
      .populate('createdBy', 'name email')
      .populate('generatedBy', 'name email')
      .populate('approvedBy', 'name email')
      .populate('paidBy', 'name email');
  }
  const doc = await query;
  if (!doc) throw ApiError.notFound('Payroll run not found.');
  return doc;
}

async function loadPayslip(id, { populate = true } = {}) {
  const query = Payslip.findById(id);
  if (populate) {
    query
      .populate('employee', 'employeeId name email mobile department designation isActive')
      .populate('payrollRun', 'runCode periodMonth periodYear status payDate currency')
      .populate('finalizedBy', 'name email');
  }
  const doc = await query;
  if (!doc) throw ApiError.notFound('Payslip not found.');
  return doc;
}

async function loadStructure(id, { populate = true } = {}) {
  const query = SalaryStructure.findById(id);
  if (populate) {
    query
      .populate('employee', 'employeeId name email department designation isActive')
      .populate('approvedBy', 'name email')
      .populate('createdBy', 'name email');
  }
  const doc = await query;
  if (!doc) throw ApiError.notFound('Salary structure not found.');
  return doc;
}

/**
 * What a run still has outstanding, in words an admin can act on.
 *
 * Only things that genuinely stop a run being approved belong here. The
 * distinction from `runWarnings` below is not cosmetic: a blocker makes
 * approval require `force`, and a list that cries wolf trains people to force
 * everything, which is how the one real blocker gets forced through too.
 */
function runBlockers(run, slips) {
  const out = [];
  if (!slips.length) {
    out.push('No payslips have been generated for this run yet.');
    return out;
  }
  const drafts = slips.filter((s) => s.status === 'draft').length;
  if (drafts) out.push(`${drafts} payslip(s) are still a draft and have not been finalised.`);

  const held = slips.filter((s) => s.status === 'on_hold').length;
  if (held) out.push(`${held} payslip(s) are on hold.`);

  const negative = slips.filter((s) => num(s.netPay) < 0);
  if (negative.length) {
    out.push(
      `${negative.length} payslip(s) have a negative net pay (${negative
        .slice(0, 3)
        .map((s) => s.employeeName || s.payslipNo)
        .join(', ')}${negative.length > 3 ? '…' : ''}).`
    );
  }

  if (!run.payDate) out.push('No pay date has been set.');
  return out;
}

/**
 * Things worth a second look that do not stop the run.
 *
 * Unmarked days are the main one. They were paid IN FULL — the safe
 * direction, and the deliberate choice this module makes (see the file
 * header, point 2) — so the run is correct as it stands. It is just worth
 * telling someone, because the other reading is that a month of attendance
 * never got recorded.
 */
function runWarnings(slips) {
  const out = [];
  const unmarked = slips.filter((s) => num(s.unmarkedDays) > 0);
  if (unmarked.length) {
    const total = unmarked.reduce((n, s) => n + num(s.unmarkedDays), 0);
    out.push(
      `${unmarked.length} payslip(s) cover ${money2(total)} working day(s) with no attendance ` +
        'record. Those days were paid in full — check them if they should not have been.'
    );
  }
  const adjusted = slips.filter((s) => s.isAdjusted).length;
  if (adjusted) out.push(`${adjusted} payslip(s) were adjusted by hand after generation.`);
  return out;
}

/** The row shape the runs list and the run drawer both render. */
function runSummary(doc, slips = null) {
  const base = {
    ...doc,
    periodLabel: periodLabel(doc.periodMonth, doc.periodYear),
    periodKey: doc.periodKey || periodKey(doc.periodMonth, doc.periodYear),
    totals: {
      employees: doc.employeeCount || 0,
      gross: money2(doc.totalGross),
      deductions: money2(doc.totalDeductions),
      net: money2(doc.totalNet),
    },
  };
  if (!slips) return base;

  const tally = Object.fromEntries(PAYSLIP_STATUSES.map((s) => [s, 0]));
  const distribution = { not_sent: 0, sent: 0, failed: 0, skipped: 0 };
  for (const s of slips) {
    if (s.status in tally) tally[s.status] += 1;
    if (s.distributionStatus in distribution) distribution[s.distributionStatus] += 1;
  }
  return { ...base, payslipCounts: tally, distributionCounts: distribution };
}

/** The row shape the payslips list and the payslip drawer both render. */
function payslipSummary(doc) {
  return {
    ...doc,
    periodLabel: periodLabel(doc.periodMonth, doc.periodYear),
    periodKey: doc.periodKey || periodKey(doc.periodMonth, doc.periodYear),
    earnings: Object.fromEntries(EARNING_FIELDS.map((f) => [f, money2(doc[f])])),
    deductions: Object.fromEntries(DEDUCTION_FIELDS.map((f) => [f, money2(doc[f])])),
    employer: { pfEmployer: money2(doc.pfEmployer), esiEmployer: money2(doc.esiEmployer) },
    totals: {
      gross: money2(doc.grossEarnings),
      deductions: money2(doc.totalDeductions),
      net: money2(doc.netPay),
      ctc: money2(doc.ctcTotal),
    },
    attendance: {
      workingDays: num(doc.workingDays),
      paidDays: num(doc.paidDays),
      lopDays: num(doc.lopDays),
      unmarkedDays: num(doc.unmarkedDays),
    },
  };
}

/** The row shape the structures list renders. */
function structureSummary(doc) {
  return {
    ...doc,
    totals: {
      gross: money2(doc.grossMonthly),
      deductions: money2(doc.deductionsMonthly),
      net: money2(doc.netMonthly),
      ctcMonthly: money2(doc.ctcMonthly),
      ctcAnnual: money2(doc.ctcAnnual),
    },
  };
}

// ── salary structures ────────────────────────────────────────────────────

/**
 * One page of salary structures.
 *
 * A plain function rather than a handler, because the CSV export needs the
 * same rows and must not be able to drift from what the screen showed.
 */
async function fetchStructurePage(query) {
  const { status, department, employee, search, includeInactive, page, limit } = query;

  const filter = {};
  if (status) {
    if (!STRUCTURE_STATUSES.includes(status)) {
      throw ApiError.badRequest(
        `"${status}" is not a structure status. Expected one of: ${STRUCTURE_STATUSES.join(', ')}.`,
        { code: 'INVALID_STATUS_FILTER' }
      );
    }
    filter.status = status;
  } else if (!includeInactive) {
    // Superseded and archived structures are history; hidden unless asked.
    filter.status = { $in: ['draft', 'active'] };
  }

  if (employee) filter.employee = employee;
  if (search) filter.structureCode = new RegExp(escapeRegex(search), 'i');

  /**
   * Department lives on `employees`, not here, so it is resolved to employee
   * ids first. As an embedded filter PostgREST would drop rows after counting
   * them and the total would be a lie.
   */
  if (department) {
    const staff = await Employee.find({ department }).select('_id').lean();
    const ids = staff.map((e) => String(e._id));
    // A named employee who is not in that department means the two filters
    // contradict each other: an empty page, not an unfiltered one.
    if (employee && !ids.includes(String(employee))) {
      return { data: [], meta: { page, limit, total: 0, pages: 1 } };
    }
    if (!ids.length) return { data: [], meta: { page, limit, total: 0, pages: 1 } };
    if (!employee) filter.employee = { $in: ids };
  }

  const [docs, total] = await Promise.all([
    SalaryStructure.find(filter)
      .populate('employee', 'employeeId name email department designation isActive')
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    SalaryStructure.countDocuments(filter),
  ]);

  return {
    data: docs.map(structureSummary),
    meta: { page, limit, total, pages: Math.ceil(total / limit) || 1 },
  };
}

/** GET /api/payroll/structures */
const listStructures = asyncHandler(async (req, res) => {
  const { data, meta } = await fetchStructurePage(req.query);
  res.json({ success: true, data, meta });
});

/** GET /api/payroll/structures/:id */
const getStructure = asyncHandler(async (req, res) => {
  const doc = await loadStructure(req.params.id);

  // How many payslips were computed from this structure. It is the reason a
  // structure cannot simply be deleted once payroll has run against it.
  const usedBy = await Payslip.countDocuments({ salaryStructure: doc._id });

  res.json({
    success: true,
    data: { ...structureSummary(doc.toObject ? doc.toObject() : doc), payslipCount: usedBy },
  });
});

/**
 * Make `next` the live structure for its employee and retire whatever held
 * that place before.
 *
 * The retiring structure gets an `effectiveTo` of the day before the new one
 * starts, so the two never claim the same day. The partial unique index in
 * 009_payroll.sql means this ordering is not optional: the old row has to
 * leave 'active' before the new one can take it.
 */
async function activateStructure(next, req) {
  const current = await SalaryStructure.findOne({
    employee: next.employee?._id || next.employee,
    status: 'active',
  });

  if (current && String(current._id) !== String(next._id)) {
    current.status = 'superseded';
    if (!current.effectiveTo && next.effectiveFrom) {
      const dayBefore = dt.dateKey(
        new Date(dt.dateKeyToUtcMidnight(next.effectiveFrom).getTime() - 86400000),
        'UTC'
      );
      assign(current, dateKeyPair('effectiveTo', dayBefore));
    }
    await current.save();
  }

  next.status = 'active';
  next.approvedBy = req?.user?._id || null;
  next.approvedAt = new Date();
  await next.save();
  return current && String(current._id) !== String(next._id) ? current : null;
}

/** POST /api/payroll/structures */
const createStructure = asyncHandler(async (req, res) => {
  const body = req.body;

  const employee = await Employee.findById(body.employee)
    .select('employeeId name email department designation isActive')
    .lean();
  if (!employee) {
    throw ApiError.badRequest('That employee does not exist.', { code: 'EMPLOYEE_NOT_FOUND' });
  }
  if (employee.isActive === false) {
    throw ApiError.conflict(
      `${employee.name} is deactivated. Reactivate them before giving them a salary structure.`,
      { code: 'EMPLOYEE_INACTIVE' }
    );
  }

  const components = {};
  for (const key of Object.keys(componentShape)) {
    if (body[key] !== undefined) components[key] = money2(body[key]);
  }

  const gross = STRUCTURE_EARNINGS.reduce((sum, f) => sum + num(components[f]), 0);
  if (gross <= 0) {
    throw ApiError.badRequest(
      'A salary structure with no earnings is not a salary. Enter at least one earning component.',
      { code: 'EMPTY_STRUCTURE' }
    );
  }

  const doc = await SalaryStructure.create({
    structureCode: await nextCode(SalaryStructure, 'structureCode', 'SAL'),
    employee: employee._id,
    // Created as a draft first even when the caller asked for it live, so the
    // activation below runs through the same path that supersedes the old one.
    status: 'draft',
    currency: body.currency,
    payFrequency: body.payFrequency,
    notes: body.notes,
    ...components,
    ...dateKeyPair('effectiveFrom', body.effectiveFrom),
    createdBy: req.user?._id || null,
  });

  let superseded = null;
  if (body.status === 'active') superseded = await activateStructure(doc, req);

  await audit.record({
    req,
    action: 'payroll.structure.create',
    entity: 'SalaryStructure',
    entityId: doc._id,
    message: `Created salary structure ${doc.structureCode} for ${employee.name} (${employee.employeeId})`,
    meta: {
      employeeId: employee.employeeId,
      status: doc.status,
      effectiveFrom: doc.effectiveFrom,
      supersededCode: superseded?.structureCode || null,
    },
  });

  res.status(201).json({ success: true, data: structureSummary(doc.toObject()) });
});

/** PUT /api/payroll/structures/:id */
const updateStructure = asyncHandler(async (req, res) => {
  const doc = await loadStructure(req.params.id, { populate: false });

  if (doc.status === 'superseded' || doc.status === 'archived') {
    throw ApiError.conflict(
      'This structure is no longer in force. It is the record of what someone used to be paid, ' +
        'and payslips point at it — create a revision instead of editing it.',
      { code: 'STRUCTURE_CLOSED' }
    );
  }

  const body = req.body;
  const components = {};
  for (const key of Object.keys(componentShape)) {
    if (body[key] !== undefined) components[key] = money2(body[key]);
  }

  assign(doc, components);
  assign(doc, {
    currency: body.currency,
    payFrequency: body.payFrequency,
    notes: body.notes,
  });
  if (body.effectiveFrom !== undefined) assign(doc, dateKeyPair('effectiveFrom', body.effectiveFrom));
  if (body.effectiveTo !== undefined) assign(doc, dateKeyPair('effectiveTo', body.effectiveTo));

  if (doc.effectiveFrom && doc.effectiveTo && doc.effectiveTo < doc.effectiveFrom) {
    throw ApiError.badRequest('A structure cannot end before it starts.', {
      code: 'DATES_OUT_OF_ORDER',
    });
  }

  const gross = STRUCTURE_EARNINGS.reduce((sum, f) => sum + num(doc[f]), 0);
  if (gross <= 0) {
    throw ApiError.badRequest('A salary structure must keep at least one earning component.', {
      code: 'EMPTY_STRUCTURE',
    });
  }

  await doc.save();

  await audit.record({
    req,
    action: 'payroll.structure.update',
    entity: 'SalaryStructure',
    entityId: doc._id,
    message: `Updated salary structure ${doc.structureCode}`,
    meta: { status: doc.status, fields: Object.keys(components) },
  });

  res.json({ success: true, data: structureSummary(doc.toObject()) });
});

/** PATCH /api/payroll/structures/:id/status */
const setStructureStatus = asyncHandler(async (req, res) => {
  const doc = await loadStructure(req.params.id, { populate: false });
  const { status, note } = req.body;

  if (status === doc.status) {
    return res.json({ success: true, data: structureSummary(doc.toObject()) });
  }

  if (status === 'active') {
    const employee = await Employee.findById(doc.employee).select('name isActive').lean();
    if (employee && employee.isActive === false) {
      throw ApiError.conflict(
        `${employee.name} is deactivated, so no structure of theirs can be the live one.`,
        { code: 'EMPLOYEE_INACTIVE' }
      );
    }
    await activateStructure(doc, req);
  } else {
    if (doc.status === 'active' && status === 'draft') {
      throw ApiError.conflict(
        'A live structure cannot be demoted to a draft. Supersede it with a revision, or archive it.',
        { code: 'INVALID_STRUCTURE_TRANSITION' }
      );
    }
    doc.status = status;
    if (note) doc.notes = note;
    await doc.save();
  }

  await audit.record({
    req,
    action: 'payroll.structure.status',
    entity: 'SalaryStructure',
    entityId: doc._id,
    message: `Salary structure ${doc.structureCode} is now ${doc.status}`,
    meta: { status: doc.status, note: note || '' },
  });

  return res.json({ success: true, data: structureSummary(doc.toObject()) });
});

/** DELETE /api/payroll/structures/:id — super admin only. */
const removeStructure = asyncHandler(async (req, res) => {
  const doc = await loadStructure(req.params.id, { populate: false });

  /**
   * A structure a payslip was computed from is evidence. The foreign key is
   * `on delete set null`, so Postgres would allow this and quietly cut the
   * payslip loose from the contract that produced it — which is exactly the
   * link someone disputing a deduction needs.
   */
  const used = await Payslip.countDocuments({ salaryStructure: doc._id });
  if (used) {
    throw ApiError.conflict(
      `${used} payslip(s) were computed from this structure, so it cannot be deleted. Archive it instead.`,
      { code: 'STRUCTURE_IN_USE' }
    );
  }
  if (doc.status === 'active') {
    throw ApiError.conflict('Archive this structure before deleting it — it is the live one.', {
      code: 'STRUCTURE_ACTIVE',
    });
  }

  const snapshot = doc.toObject ? doc.toObject() : doc;
  await SalaryStructure.deleteOne({ _id: doc._id });

  await audit.record({
    req,
    action: 'payroll.structure.delete',
    entity: 'SalaryStructure',
    entityId: doc._id,
    message: `Deleted salary structure ${snapshot.structureCode}`,
    meta: { snapshot },
  });

  res.json({ success: true, data: { deleted: true } });
});

// ── payroll runs ─────────────────────────────────────────────────────────

async function fetchRunPage(query) {
  const { status, periodYear, periodMonth, search, includeCancelled, page, limit } = query;

  const filter = {};
  if (status) {
    if (!RUN_STATUSES.includes(status)) {
      throw ApiError.badRequest(
        `"${status}" is not a run status. Expected one of: ${RUN_STATUSES.join(', ')}.`,
        { code: 'INVALID_STATUS_FILTER' }
      );
    }
    filter.status = status;
  } else if (!includeCancelled) {
    filter.status = { $ne: 'cancelled' };
  }
  if (periodYear) filter.periodYear = periodYear;
  if (periodMonth) filter.periodMonth = periodMonth;
  if (search) {
    const rx = new RegExp(escapeRegex(search), 'i');
    filter.$or = [{ runCode: rx }, { label: rx }];
  }

  const [docs, total] = await Promise.all([
    PayrollRun.find(filter)
      .populate('createdBy', 'name email')
      .populate('approvedBy', 'name email')
      .sort({ periodYear: -1, periodMonth: -1, createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    PayrollRun.countDocuments(filter),
  ]);

  // Payslip status counts for the whole page in one round trip, rather than
  // one request per run.
  const ids = docs.map((d) => String(d._id));
  const slips = ids.length
    ? await Payslip.find({ payrollRun: { $in: ids } })
        .select('payrollRun status distributionStatus netPay employeeName payslipNo unmarkedDays')
        .lean()
    : [];
  const byRun = groupBy(slips, 'payrollRun');

  return {
    data: docs.map((doc) => runSummary(doc, byRun.get(String(doc._id)) || [])),
    meta: { page, limit, total, pages: Math.ceil(total / limit) || 1 },
  };
}

/** GET /api/payroll/runs */
const listRuns = asyncHandler(async (req, res) => {
  const { data, meta } = await fetchRunPage(req.query);
  res.json({ success: true, data, meta });
});

/** GET /api/payroll/runs/:id */
const getRun = asyncHandler(async (req, res) => {
  const doc = await loadRun(req.params.id);
  const slips = await Payslip.find({ payrollRun: doc._id })
    .populate('employee', 'employeeId name email department designation')
    .sort({ employeeName: 1 })
    .lean();

  const plain = doc.toObject ? doc.toObject() : doc;
  res.json({
    success: true,
    data: {
      ...runSummary(plain, slips),
      payslips: slips.map(payslipSummary),
      blockers: runBlockers(plain, slips),
      warnings: runWarnings(slips),
      allowedTransitions: RUN_FLOW[plain.status] || [],
    },
  });
});

/** POST /api/payroll/runs */
const createRun = asyncHandler(async (req, res) => {
  const body = req.body;

  const open = await PayrollRun.findOne({
    periodMonth: body.periodMonth,
    periodYear: body.periodYear,
    status: { $ne: 'cancelled' },
  })
    .select('runCode status')
    .lean();
  if (open) {
    throw ApiError.conflict(
      `${periodLabel(body.periodMonth, body.periodYear)} already has a payroll run (${open.runCode}, ${open.status}). Cancel it before starting another.`,
      { code: 'RUN_ALREADY_OPEN' }
    );
  }

  const doc = await PayrollRun.create({
    runCode: await nextCode(PayrollRun, 'runCode', 'PAY'),
    periodMonth: body.periodMonth,
    periodYear: body.periodYear,
    label: body.label || periodLabel(body.periodMonth, body.periodYear),
    paymentMode: body.paymentMode,
    currency: body.currency,
    notes: body.notes,
    ...dateKeyPair('payDate', body.payDate),
    createdBy: req.user?._id || null,
  });

  await audit.record({
    req,
    action: 'payroll.run.create',
    entity: 'PayrollRun',
    entityId: doc._id,
    message: `Opened payroll run ${doc.runCode} for ${periodLabel(doc.periodMonth, doc.periodYear)}`,
    meta: { period: periodKey(doc.periodMonth, doc.periodYear), payDate: doc.payDate || null },
  });

  res.status(201).json({ success: true, data: runSummary(doc.toObject(), []) });
});

/** PUT /api/payroll/runs/:id */
const updateRun = asyncHandler(async (req, res) => {
  const doc = await loadRun(req.params.id, { populate: false });
  if (['paid', 'cancelled'].includes(doc.status)) {
    throw ApiError.conflict(
      `A ${doc.status} run is the record of what happened and is not edited.`,
      { code: 'RUN_CLOSED' }
    );
  }

  const body = req.body;
  assign(doc, { label: body.label, paymentMode: body.paymentMode, notes: body.notes });
  if (body.payDate !== undefined) assign(doc, dateKeyPair('payDate', body.payDate));
  await doc.save();

  await audit.record({
    req,
    action: 'payroll.run.update',
    entity: 'PayrollRun',
    entityId: doc._id,
    message: `Updated payroll run ${doc.runCode}`,
    meta: { payDate: doc.payDate || null },
  });

  res.json({ success: true, data: runSummary(doc.toObject()) });
});

/**
 * POST /api/payroll/runs/:id/generate
 *
 * Build or rebuild the run's payslips from each employee's live salary
 * structure and their attendance for the period.
 *
 * Two properties this deliberately has:
 *
 *   - It is idempotent. Running it twice produces the same payslips, not two
 *     sets. The unique (run, employee) index in 009_payroll.sql backs that up
 *     rather than trusting the loop below to be careful.
 *   - It reports what it did NOT do. An employee with no active structure is
 *     returned by name in `skipped`, with the reason. A generation step that
 *     silently leaves someone out is how people miss a payday.
 */
const generatePayslips = asyncHandler(async (req, res) => {
  const run = await loadRun(req.params.id, { populate: false });

  if (!['draft', 'processing'].includes(run.status)) {
    throw ApiError.conflict(
      `This run is ${run.status}. Payslips can only be generated while it is a draft or being processed.`,
      { code: 'RUN_NOT_EDITABLE' }
    );
  }

  const { start, end } = periodBounds(run.periodMonth, run.periodYear);
  const dayKeys = dt.dateKeyRange(start, end, 31);

  // ── who is in this run ────────────────────────────────────────────────
  const employeeFilter = { isActive: true };
  if (req.body.employees?.length) employeeFilter._id = { $in: req.body.employees };

  const staff = await Employee.find(employeeFilter)
    .select('employeeId name email department designation officeLocation shift isActive')
    .lean();

  if (!staff.length) {
    throw ApiError.badRequest('There are no active employees to run payroll for.', {
      code: 'NO_EMPLOYEES',
    });
  }

  const staffIds = staff.map((e) => String(e._id));

  // ── everything the loop needs, fetched once ───────────────────────────
  const [structures, attendance, holidays, shifts, existing] = await Promise.all([
    SalaryStructure.find({ employee: { $in: staffIds }, status: 'active' }).lean(),
    Attendance.find({ employee: { $in: staffIds }, date: { $gte: start, $lte: end } })
      .select('employee date status')
      .lean(),
    Holiday.find({ date: { $gte: start, $lte: end } })
      .select('date officeLocation')
      .lean(),
    Shift.find({}).select('_id workingDays').lean(),
    Payslip.find({ payrollRun: run._id }).lean(),
  ]);

  const structureBy = new Map(structures.map((s) => [String(s.employee?._id || s.employee), s]));
  const shiftBy = new Map(shifts.map((s) => [String(s._id), s]));
  const existingBy = new Map(existing.map((p) => [String(p.employee?._id || p.employee), p]));

  const attendanceBy = new Map();
  for (const row of attendance) {
    const key = String(row.employee?._id || row.employee);
    if (!attendanceBy.has(key)) attendanceBy.set(key, new Map());
    attendanceBy.get(key).set(row.date, row);
  }

  // A holiday with no office applies to everyone; one with an office applies
  // only there. Building both lists once beats a filter per employee per day.
  const companyHolidays = holidays.filter((h) => !h.officeLocation).map((h) => h.date);
  const officeHolidays = new Map();
  for (const h of holidays) {
    if (!h.officeLocation) continue;
    const key = String(h.officeLocation?._id || h.officeLocation);
    if (!officeHolidays.has(key)) officeHolidays.set(key, []);
    officeHolidays.get(key).push(h.date);
  }

  const created = [];
  const updated = [];
  const skipped = [];

  for (const person of staff) {
    const pid = String(person._id);
    const structure = structureBy.get(pid);

    if (!structure) {
      skipped.push({
        employee: person.name,
        employeeId: person.employeeId,
        reason: 'No active salary structure',
      });
      continue;
    }

    const prior = existingBy.get(pid);
    /**
     * A payslip that has been finalised, paid or deliberately put on hold is
     * not a draft to be recomputed. `overwriteAdjusted` does not reach these
     * either — it covers hand-edited DRAFTS, not decisions already taken.
     */
    if (prior && prior.status !== 'draft') {
      skipped.push({
        employee: person.name,
        employeeId: person.employeeId,
        reason: `Payslip is already ${prior.status}`,
      });
      continue;
    }
    if (prior && prior.isAdjusted && !req.body.overwriteAdjusted) {
      skipped.push({
        employee: person.name,
        employeeId: person.employeeId,
        reason: 'Payslip was adjusted by hand',
      });
      continue;
    }

    const shift = person.shift ? shiftBy.get(String(person.shift?._id || person.shift)) : null;
    const working = Array.isArray(shift?.workingDays) && shift.workingDays.length
      ? shift.workingDays
      : [1, 2, 3, 4, 5];
    const weeklyOffs = [0, 1, 2, 3, 4, 5, 6].filter((d) => !working.includes(d));

    const holidayKeys = [
      ...companyHolidays,
      ...(officeHolidays.get(String(person.officeLocation?._id || person.officeLocation)) || []),
    ];

    const attendanceSummary = attendanceDays({
      dayKeys,
      weeklyOffs,
      holidayKeys,
      byDate: attendanceBy.get(pid) || new Map(),
    });

    const lopDeduction = lopDeductionFor(
      structure.grossMonthly,
      attendanceSummary.lopDays,
      attendanceSummary.workingDays
    );

    const figures = {
      salaryStructure: structure._id,
      employeeId: person.employeeId,
      employeeName: person.name,
      department: person.department || '',
      designation: person.designation || '',
      workingDays: attendanceSummary.workingDays,
      paidDays: attendanceSummary.paidDays,
      lopDays: attendanceSummary.lopDays,
      unmarkedDays: attendanceSummary.unmarkedDays,
      basic: money2(structure.basic),
      hra: money2(structure.hra),
      conveyance: money2(structure.conveyance),
      medical: money2(structure.medical),
      specialAllowance: money2(structure.specialAllowance),
      otherAllowance: money2(structure.otherAllowance),
      pfEmployee: money2(structure.pfEmployee),
      esiEmployee: money2(structure.esiEmployee),
      professionalTax: money2(structure.professionalTax),
      incomeTax: money2(structure.incomeTax),
      otherDeduction: money2(structure.otherDeduction),
      pfEmployer: money2(structure.pfEmployer),
      esiEmployer: money2(structure.esiEmployer),
      lopDeduction,
    };

    if (prior) {
      const doc = await Payslip.findById(prior._id); // eslint-disable-line no-await-in-loop
      assign(doc, figures);
      doc.isAdjusted = false;
      await doc.save(); // eslint-disable-line no-await-in-loop
      updated.push(person.employeeId);
    } else {
      // eslint-disable-next-line no-await-in-loop
      await Payslip.create({
        payslipNo: await nextPayslipNo(run.periodMonth, run.periodYear), // eslint-disable-line no-await-in-loop
        payrollRun: run._id,
        employee: person._id,
        periodMonth: run.periodMonth,
        periodYear: run.periodYear,
        paymentMode: run.paymentMode,
        ...figures,
      });
      created.push(person.employeeId);
    }
  }

  /**
   * Nothing produced AND nothing already there is a real failure — the caller
   * asked for payslips and has none. Nothing produced when the run already
   * holds payslips is not: it means every one of them was deliberately left
   * alone (finalised, paid, held, or adjusted by hand), which is the correct
   * outcome and is reported in `skipped` rather than raised as an error.
   */
  if (!created.length && !updated.length && !existing.length) {
    throw ApiError.badRequest(
      'Nothing could be generated — none of the selected employees has an active salary structure.',
      { code: 'NOTHING_TO_GENERATE', details: { skipped } }
    );
  }

  run.status = 'processing';
  run.generatedAt = new Date();
  run.generatedBy = req.user?._id || null;
  await run.save();
  await recalcRun(run._id);

  await audit.record({
    req,
    action: 'payroll.run.generate',
    entity: 'PayrollRun',
    entityId: run._id,
    message: `Generated payroll for ${periodLabel(run.periodMonth, run.periodYear)}: ${created.length} new, ${updated.length} updated, ${skipped.length} skipped`,
    meta: { created: created.length, updated: updated.length, skipped },
  });

  const fresh = await loadRun(run._id, { populate: false });
  const slips = await Payslip.find({ payrollRun: run._id }).lean();

  res.json({
    success: true,
    data: {
      ...runSummary(fresh.toObject(), slips),
      generated: { created: created.length, updated: updated.length, skipped },
      blockers: runBlockers(fresh.toObject(), slips),
      warnings: runWarnings(slips),
    },
  });
});

/**
 * PATCH /api/payroll/runs/:id/status
 *
 * The run's one state machine. Approving a run with outstanding payslips
 * needs `force` and names what was outstanding in the audit entry — the
 * point is not to make it impossible, it is to make it deliberate and
 * attributable.
 */
const setRunStatus = asyncHandler(async (req, res) => {
  const run = await loadRun(req.params.id, { populate: false });
  const { status, force, reason, payDate } = req.body;

  if (status === run.status) {
    return res.json({ success: true, data: runSummary(run.toObject()) });
  }

  const allowed = RUN_FLOW[run.status] || [];
  if (!allowed.includes(status)) {
    throw ApiError.conflict(
      allowed.length
        ? `A ${run.status} run cannot move to ${status}. From here it can only go to: ${allowed.join(', ')}.`
        : `A ${run.status} run is final and cannot change status.`,
      { code: 'INVALID_RUN_TRANSITION', details: { from: run.status, allowed } }
    );
  }

  if (status === 'cancelled' && !reason) {
    throw ApiError.badRequest('Say why this run is being cancelled — it stays on the record.', {
      code: 'REASON_REQUIRED',
    });
  }

  const slips = await Payslip.find({ payrollRun: run._id }).lean();
  const outstanding = runBlockers(run.toObject ? run.toObject() : run, slips);

  /**
   * Approval is the signature. A negative net pay is never forced through
   * here, however senior the person clicking: it means the employee owes the
   * company money this month, and that is a conversation, not a payroll run.
   */
  if (status === 'approved') {
    const negative = slips.filter((s) => num(s.netPay) < 0);
    if (negative.length) {
      throw ApiError.conflict(
        `${negative.length} payslip(s) have a negative net pay. Fix or hold them before approving the run.`,
        {
          code: 'NEGATIVE_NET_PAY',
          details: { employees: negative.map((s) => s.employeeName || s.payslipNo) },
        }
      );
    }
    if (!slips.length) {
      throw ApiError.conflict('There is nothing to approve — this run has no payslips.', {
        code: 'RUN_EMPTY',
      });
    }
    if (outstanding.length && !force) {
      throw ApiError.conflict('This run still has items outstanding.', {
        code: 'RUN_INCOMPLETE',
        details: { blockers: outstanding },
      });
    }
  }

  if (status === 'paid') {
    const unfinalized = slips.filter((s) => s.status === 'draft').length;
    if (unfinalized && !force) {
      throw ApiError.conflict(
        `${unfinalized} payslip(s) are still drafts. Finalise them before marking the run paid.`,
        { code: 'PAYSLIPS_NOT_FINAL' }
      );
    }
  }

  const previous = run.status;
  run.status = status;
  if (payDate !== undefined) assign(run, dateKeyPair('payDate', payDate));

  if (status === 'approved') {
    run.approvedBy = req.user?._id || null;
    run.approvedAt = new Date();
  }
  if (status === 'cancelled') run.cancelReason = reason || '';
  if (status === 'paid') {
    run.paidBy = req.user?._id || null;
    run.paidAt = new Date();
    if (!run.payDate) assign(run, dateKeyPair('payDate', dt.dateKey(new Date())));
  }
  await run.save();

  /**
   * Marking the run paid marks its payslips paid too. Leaving forty payslips
   * saying "finalized" under a run that says "paid" would make the two
   * screens disagree about whether someone has been paid.
   */
  let touched = 0;
  if (status === 'paid') {
    const paidOn = run.payDate || dt.dateKey(new Date());
    for (const slip of slips) {
      if (slip.status === 'paid') continue;
      // eslint-disable-next-line no-await-in-loop
      const doc = await Payslip.findById(slip._id);
      doc.status = 'paid';
      doc.paymentMode = run.paymentMode;
      assign(doc, dateKeyPair('paidOn', paidOn));
      // eslint-disable-next-line no-await-in-loop
      await doc.save();
      touched += 1;
    }
  }

  await audit.record({
    req,
    action: `payroll.run.${status}`,
    entity: 'PayrollRun',
    entityId: run._id,
    message: `Payroll run ${run.runCode} moved from ${previous} to ${status}${force && outstanding.length ? ' (forced)' : ''}`,
    meta: {
      from: previous,
      to: status,
      forced: Boolean(force && outstanding.length),
      blockers: force ? outstanding : [],
      reason: reason || '',
      payslipsMarkedPaid: touched,
    },
  });

  const slipsAfter = await Payslip.find({ payrollRun: run._id }).lean();
  return res.json({
    success: true,
    data: {
      ...runSummary(run.toObject(), slipsAfter),
      blockers: runBlockers(run.toObject(), slipsAfter),
      warnings: runWarnings(slipsAfter),
      allowedTransitions: RUN_FLOW[run.status] || [],
    },
  });
});

/** DELETE /api/payroll/runs/:id — super admin only, and never once paid. */
const removeRun = asyncHandler(async (req, res) => {
  const run = await loadRun(req.params.id, { populate: false });
  if (run.status === 'paid') {
    throw ApiError.conflict(
      'A paid run cannot be deleted. It is the record of money that left the company.',
      { code: 'RUN_PAID' }
    );
  }

  const slips = await Payslip.countDocuments({ payrollRun: run._id });
  const snapshot = run.toObject ? run.toObject() : run;
  // The foreign keys cascade, so this takes the payslips and their logs too.
  await PayrollRun.deleteOne({ _id: run._id });

  await audit.record({
    req,
    action: 'payroll.run.delete',
    entity: 'PayrollRun',
    entityId: run._id,
    message: `Deleted payroll run ${snapshot.runCode} and its ${slips} payslip(s)`,
    meta: { snapshot, payslipsDeleted: slips },
  });

  res.json({ success: true, data: { deleted: true, payslipsDeleted: slips } });
});

// ── payslips ─────────────────────────────────────────────────────────────

async function fetchPayslipPage(query) {
  const {
    run,
    employee,
    status,
    distributionStatus,
    department,
    periodYear,
    periodMonth,
    search,
    page,
    limit,
  } = query;

  const filter = {};
  if (run) filter.payrollRun = run;
  if (employee) filter.employee = employee;
  if (status) {
    if (!PAYSLIP_STATUSES.includes(status)) {
      throw ApiError.badRequest(
        `"${status}" is not a payslip status. Expected one of: ${PAYSLIP_STATUSES.join(', ')}.`,
        { code: 'INVALID_STATUS_FILTER' }
      );
    }
    filter.status = status;
  }
  if (distributionStatus) filter.distributionStatus = distributionStatus;
  if (periodYear) filter.periodYear = periodYear;
  if (periodMonth) filter.periodMonth = periodMonth;
  if (department) filter.department = department;
  if (search) {
    const rx = new RegExp(escapeRegex(search), 'i');
    filter.$or = [{ payslipNo: rx }, { employeeName: rx }, { employeeId: rx }];
  }

  const [docs, total] = await Promise.all([
    Payslip.find(filter)
      .populate('employee', 'employeeId name email department designation')
      .populate('payrollRun', 'runCode status payDate currency')
      .sort({ periodYear: -1, periodMonth: -1, employeeName: 1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    Payslip.countDocuments(filter),
  ]);

  return {
    data: docs.map(payslipSummary),
    meta: { page, limit, total, pages: Math.ceil(total / limit) || 1 },
  };
}

/** GET /api/payroll/payslips */
const listPayslips = asyncHandler(async (req, res) => {
  const { data, meta } = await fetchPayslipPage(req.query);
  res.json({ success: true, data, meta });
});

/** GET /api/payroll/payslips/:id */
const getPayslip = asyncHandler(async (req, res) => {
  const doc = await loadPayslip(req.params.id);
  const logs = await DistributionLog.find({ payslip: doc._id })
    .populate('requestedBy', 'name email')
    .sort({ createdAt: -1 })
    .limit(20)
    .lean();

  res.json({
    success: true,
    data: { ...payslipSummary(doc.toObject ? doc.toObject() : doc), distributionLogs: logs },
  });
});

/**
 * PUT /api/payroll/payslips/:id
 *
 * Hand adjustments, while the run is still being built. Every edit sets
 * `isAdjusted`, which is what stops the next `generate` from silently
 * overwriting the correction someone just made.
 */
const updatePayslip = asyncHandler(async (req, res) => {
  const doc = await loadPayslip(req.params.id, { populate: false });
  const run = await PayrollRun.findById(doc.payrollRun).select('status runCode').lean();

  if (!run || !['draft', 'processing'].includes(run.status)) {
    throw ApiError.conflict(
      `The run for this payslip is ${run ? run.status : 'missing'}. Figures are only editable while it is a draft or being processed.`,
      { code: 'RUN_NOT_EDITABLE' }
    );
  }
  if (doc.status !== 'draft') {
    throw ApiError.conflict(
      `This payslip is ${doc.status}. Move it back to draft before changing the figures.`,
      { code: 'PAYSLIP_NOT_DRAFT' }
    );
  }

  const body = req.body;
  const patch = {};
  for (const [k, v] of Object.entries(body)) if (v !== undefined) patch[k] = v;

  // Round every money field; leave day counts and text alone.
  const moneyKeys = new Set([...EARNING_FIELDS, ...DEDUCTION_FIELDS, 'pfEmployer', 'esiEmployer']);
  for (const key of Object.keys(patch)) if (moneyKeys.has(key)) patch[key] = money2(patch[key]);

  if (patch.lopDays !== undefined || patch.workingDays !== undefined) {
    const workingDays = num(patch.workingDays ?? doc.workingDays);
    const lopDays = num(patch.lopDays ?? doc.lopDays);
    if (lopDays > workingDays) {
      throw ApiError.badRequest(
        `Loss of pay cannot exceed the ${workingDays} working day(s) in this period.`,
        { code: 'LOP_EXCEEDS_PERIOD' }
      );
    }
    // Paid days follow from the two unless the caller set them explicitly.
    if (patch.paidDays === undefined) patch.paidDays = money2(workingDays - lopDays);
  }

  assign(doc, patch);
  doc.isAdjusted = true;
  await doc.save();
  await recalcRun(doc.payrollRun?._id || doc.payrollRun);

  await audit.record({
    req,
    action: 'payroll.payslip.update',
    entity: 'Payslip',
    entityId: doc._id,
    message: `Adjusted payslip ${doc.payslipNo} for ${doc.employeeName}`,
    meta: { fields: Object.keys(patch), netPay: num(doc.netPay) },
  });

  const fresh = await loadPayslip(doc._id, { populate: false });
  res.json({ success: true, data: payslipSummary(fresh.toObject()) });
});

/** PATCH /api/payroll/payslips/:id/status */
const setPayslipStatus = asyncHandler(async (req, res) => {
  const doc = await loadPayslip(req.params.id, { populate: false });
  const { status, paymentMode, paymentReference, paidOn, remarks } = req.body;

  /**
   * The one rule worth enforcing here rather than at approval: a payslip
   * whose net pay is negative is not finalised. Whatever the arithmetic says,
   * "we are paying you minus four thousand rupees" is not a finished payslip.
   */
  if ((status === 'finalized' || status === 'paid') && num(doc.netPay) < 0) {
    throw ApiError.conflict(
      `This payslip's net pay is negative (${num(doc.netPay)}). Correct the figures before finalising it.`,
      { code: 'NEGATIVE_NET_PAY' }
    );
  }

  if (status === 'paid' && !paymentReference && !doc.paymentReference) {
    throw ApiError.badRequest(
      'Record the payment reference — a payslip marked paid with nothing to trace it to is not evidence of anything.',
      { code: 'PAYMENT_REFERENCE_REQUIRED' }
    );
  }

  if (doc.status === 'paid' && status !== 'paid') {
    throw ApiError.conflict(
      'This payslip is already paid. Money that has left cannot be un-paid by changing a status.',
      { code: 'PAYSLIP_PAID' }
    );
  }

  const previous = doc.status;
  doc.status = status;
  assign(doc, { paymentMode, paymentReference, remarks });
  if (paidOn !== undefined) assign(doc, dateKeyPair('paidOn', paidOn));

  if (status === 'finalized') {
    doc.finalizedBy = req.user?._id || null;
    doc.finalizedAt = new Date();
  }
  if (status === 'paid' && !doc.paidOn) assign(doc, dateKeyPair('paidOn', dt.dateKey(new Date())));

  await doc.save();

  await audit.record({
    req,
    action: `payroll.payslip.${status}`,
    entity: 'Payslip',
    entityId: doc._id,
    message: `Payslip ${doc.payslipNo} (${doc.employeeName}) moved from ${previous} to ${status}`,
    meta: { from: previous, to: status, netPay: num(doc.netPay), reference: doc.paymentReference },
  });

  res.json({ success: true, data: payslipSummary(doc.toObject()) });
});

// ── distribution ─────────────────────────────────────────────────────────

const currency = (n, code = 'INR') => `${code} ${money2(n).toFixed(2)}`;

/**
 * Deliver one payslip and write the log row for the attempt.
 *
 * Three outcomes, and the difference between them matters to an employee
 * asking where their payslip is:
 *
 *   skipped  we never tried — no address on file, nothing to send to
 *   failed   we tried and the provider rejected it
 *   sent     it left
 *
 * `email.send()` is best-effort by contract and never throws, so a dead SMTP
 * server produces a `failed` row rather than a 500 for the whole batch.
 */
async function deliverOne(slip, run, channel, req) {
  const employee = slip.employee && slip.employee.email !== undefined
    ? slip.employee
    : await Employee.findById(slip.employee?._id || slip.employee)
        .select('name email mobile employeeId')
        .lean();

  const recipient = channel === 'email' ? employee?.email || '' : employee?.mobile || '';
  const label = periodLabel(slip.periodMonth, slip.periodYear);
  const subject = `Payslip for ${label} — ${config.seed?.companyName || 'Payroll'}`;

  const base = {
    payrollRun: run._id,
    payslip: slip._id,
    employee: employee?._id || slip.employee,
    employeeId: employee?.employeeId || slip.employeeId || '',
    employeeName: employee?.name || slip.employeeName || '',
    channel,
    recipient,
    subject,
    requestedBy: req.user?._id || null,
  };

  if (!recipient) {
    await DistributionLog.create({
      ...base,
      status: 'skipped',
      error: channel === 'email' ? 'No email address on file' : 'No mobile number on file',
    });
    return 'skipped';
  }

  // Only email is wired to a provider. The other channels record the intent
  // and say so, rather than claiming a delivery that never happened.
  if (channel !== 'email') {
    await DistributionLog.create({
      ...base,
      status: 'skipped',
      error: `No ${channel} provider is configured`,
    });
    return 'skipped';
  }

  const rows = [
    ['Period', label],
    ['Payslip no.', slip.payslipNo],
    ['Working days', String(num(slip.workingDays))],
    ['Paid days', String(num(slip.paidDays))],
    ['Loss of pay', `${num(slip.lopDays)} day(s)`],
    ['Gross earnings', currency(slip.grossEarnings, run.currency)],
    ['Total deductions', currency(slip.totalDeductions, run.currency)],
    ['Net pay', currency(slip.netPay, run.currency)],
  ];

  const escape = (s) =>
    String(s ?? '').replace(
      /[&<>"']/g,
      (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
    );

  const result = await email.send({
    to: recipient,
    subject,
    text: rows.map(([k, v]) => `${k}: ${v}`).join('\n'),
    html:
      `<h2 style="font-family:system-ui;color:#0B2545;">Payslip — ${escape(label)}</h2>` +
      `<p style="font-family:system-ui;">Hello ${escape(employee?.name || 'there')}, here is your payslip summary.</p>` +
      '<table style="font-family:system-ui;border-collapse:collapse;">' +
      rows
        .map(
          ([k, v]) =>
            `<tr><td style="padding:6px 16px 6px 0;color:#64748B;">${escape(k)}</td>` +
            `<td style="padding:6px 0;font-weight:600;">${escape(v)}</td></tr>`
        )
        .join('') +
      '</table>',
  });

  await DistributionLog.create({
    ...base,
    status: result.delivered ? 'sent' : 'failed',
    provider: result.provider || '',
    error: result.error || '',
    sentAt: result.delivered ? new Date() : null,
  });

  const doc = await Payslip.findById(slip._id);
  doc.distributionStatus = result.delivered ? 'sent' : 'failed';
  doc.distributedAt = new Date();
  await doc.save();

  return result.delivered ? 'sent' : 'failed';
}

/** POST /api/payroll/runs/:id/distribute — the whole run. */
const distributeRun = asyncHandler(async (req, res) => {
  const run = await loadRun(req.params.id, { populate: false });

  if (!['approved', 'paid'].includes(run.status)) {
    throw ApiError.conflict(
      `This run is ${run.status}. Payslips are only sent out once the run is approved — sending a draft figure to forty people is not something that can be taken back.`,
      { code: 'RUN_NOT_APPROVED' }
    );
  }

  const filter = { payrollRun: run._id, status: { $ne: 'draft' } };
  if (!req.body.resend) filter.distributionStatus = { $ne: 'sent' };

  const slips = await Payslip.find(filter)
    .populate('employee', 'employeeId name email mobile')
    .lean();

  if (!slips.length) {
    throw ApiError.badRequest(
      req.body.resend
        ? 'There are no finalised payslips in this run to send.'
        : 'Every finalised payslip in this run has already been sent. Tick "resend" to send them again.',
      { code: 'NOTHING_TO_SEND' }
    );
  }

  const tally = { sent: 0, failed: 0, skipped: 0 };
  for (const slip of slips) {
    // eslint-disable-next-line no-await-in-loop
    const outcome = await deliverOne(slip, run, req.body.channel, req);
    tally[outcome] += 1;
  }

  await audit.record({
    req,
    action: 'payroll.run.distribute',
    entity: 'PayrollRun',
    entityId: run._id,
    message: `Distributed ${periodLabel(run.periodMonth, run.periodYear)} payslips by ${req.body.channel}: ${tally.sent} sent, ${tally.failed} failed, ${tally.skipped} skipped`,
    outcome: tally.failed ? 'failure' : 'success',
    meta: { channel: req.body.channel, ...tally, resend: Boolean(req.body.resend) },
  });

  res.json({ success: true, data: { ...tally, total: slips.length } });
});

/** POST /api/payroll/payslips/:id/distribute — one payslip. */
const distributePayslip = asyncHandler(async (req, res) => {
  const slip = await loadPayslip(req.params.id, { populate: false });
  const run = await PayrollRun.findById(slip.payrollRun).lean();

  if (!run || !['approved', 'paid'].includes(run.status)) {
    throw ApiError.conflict(
      `This payslip's run is ${run ? run.status : 'missing'}. Payslips are only sent once the run is approved.`,
      { code: 'RUN_NOT_APPROVED' }
    );
  }
  if (slip.status === 'draft') {
    throw ApiError.conflict('Finalise this payslip before sending it.', {
      code: 'PAYSLIP_NOT_FINAL',
    });
  }

  const outcome = await deliverOne(slip.toObject ? slip.toObject() : slip, run, req.body.channel, req);

  await audit.record({
    req,
    action: 'payroll.payslip.distribute',
    entity: 'Payslip',
    entityId: slip._id,
    message: `Payslip ${slip.payslipNo} for ${slip.employeeName}: ${outcome} by ${req.body.channel}`,
    outcome: outcome === 'failed' ? 'failure' : 'success',
    meta: { channel: req.body.channel, outcome },
  });

  const fresh = await loadPayslip(slip._id, { populate: false });
  res.json({ success: true, data: { outcome, payslip: payslipSummary(fresh.toObject()) } });
});

// ── distribution logs ────────────────────────────────────────────────────

async function fetchLogPage(query) {
  const { run, payslip, status, channel, search, from, to, page, limit } = query;

  const filter = {};
  if (run) filter.payrollRun = run;
  if (payslip) filter.payslip = payslip;
  if (status) filter.status = status;
  if (channel) filter.channel = channel;
  if (search) {
    const rx = new RegExp(escapeRegex(search), 'i');
    filter.$or = [{ employeeName: rx }, { employeeId: rx }, { recipient: rx }];
  }
  if (from || to) {
    filter.createdAt = {};
    if (from) filter.createdAt.$gte = dt.dateKeyToUtcMidnight(from);
    // `to` is an inclusive day, so the window ends at the next midnight.
    if (to) filter.createdAt.$lt = new Date(dt.dateKeyToUtcMidnight(to).getTime() + 86400000);
  }

  const [docs, total] = await Promise.all([
    DistributionLog.find(filter)
      .populate('payrollRun', 'runCode periodMonth periodYear')
      .populate('requestedBy', 'name email')
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    DistributionLog.countDocuments(filter),
  ]);

  return {
    data: docs.map((d) => ({
      ...d,
      periodLabel: d.payrollRun ? periodLabel(d.payrollRun.periodMonth, d.payrollRun.periodYear) : '',
    })),
    meta: { page, limit, total, pages: Math.ceil(total / limit) || 1 },
  };
}

/** GET /api/payroll/logs */
const listLogs = asyncHandler(async (req, res) => {
  const { data, meta } = await fetchLogPage(req.query);
  res.json({ success: true, data, meta });
});

// ── dashboard ────────────────────────────────────────────────────────────

/**
 * GET /api/payroll/stats — the four dashboard cards, the tab counters and
 * the current month at a glance.
 *
 * The Full & Final card reads `exit_settlements`, not a payroll table. A
 * final settlement IS payroll — it is the last money a person is owed — and
 * offboarding already owns that row. Copying the figures into a second table
 * so this screen could read its own would create two answers to "what are we
 * paying them", which is the one thing payroll must not have.
 */
const stats = asyncHandler(async (req, res) => {
  const now = new Date();
  const thisMonth = { month: now.getUTCMonth() + 1, year: now.getUTCFullYear() };

  const [
    structuresTotal,
    structuresActive,
    structuresDraft,
    runsTotal,
    runsOpen,
    runsPaid,
    payslipsTotal,
    payslipsPending,
    payslipsPaid,
    sendFailures,
    settlements,
    settlementsPending,
    currentRun,
  ] = await Promise.all([
    SalaryStructure.countDocuments({}),
    SalaryStructure.countDocuments({ status: 'active' }),
    SalaryStructure.countDocuments({ status: 'draft' }),
    PayrollRun.countDocuments({}),
    PayrollRun.countDocuments({ status: { $in: ['draft', 'processing', 'review', 'approved'] } }),
    PayrollRun.countDocuments({ status: 'paid' }),
    Payslip.countDocuments({}),
    Payslip.countDocuments({ status: { $in: ['draft', 'on_hold'] } }),
    Payslip.countDocuments({ status: 'paid' }),
    DistributionLog.countDocuments({ status: 'failed' }),
    ExitSettlement.countDocuments({}),
    ExitSettlement.countDocuments({ status: { $ne: 'paid' } }),
    PayrollRun.findOne({
      periodMonth: thisMonth.month,
      periodYear: thisMonth.year,
      status: { $ne: 'cancelled' },
    }).lean(),
  ]);

  // How many active employees still have no live structure. The number that
  // decides whether the next run will quietly leave someone out.
  const [activeStaff, structuresWithEmployee] = await Promise.all([
    Employee.countDocuments({ isActive: true }),
    SalaryStructure.find({ status: 'active' }).select('employee').lean(),
  ]);
  const covered = new Set(
    structuresWithEmployee.map((s) => String(s.employee?._id || s.employee))
  ).size;

  res.json({
    success: true,
    data: {
      structures: {
        total: structuresTotal,
        active: structuresActive,
        draft: structuresDraft,
        uncovered: Math.max(0, activeStaff - covered),
        activeEmployees: activeStaff,
      },
      runs: { total: runsTotal, open: runsOpen, paid: runsPaid },
      payslips: { total: payslipsTotal, pending: payslipsPending, paid: payslipsPaid },
      settlements: { total: settlements, pending: settlementsPending },
      distribution: { failed: sendFailures },
      currentPeriod: {
        label: periodLabel(thisMonth.month, thisMonth.year),
        month: thisMonth.month,
        year: thisMonth.year,
        run: currentRun
          ? {
              _id: currentRun._id,
              runCode: currentRun.runCode,
              status: currentRun.status,
              employeeCount: currentRun.employeeCount,
              totalNet: money2(currentRun.totalNet),
              payDate: currentRun.payDate || null,
            }
          : null,
      },
      tabs: {
        structures: structuresActive,
        runs: runsOpen,
        payslips: payslipsPending,
        logs: sendFailures,
      },
    },
  });
});

// ── export ───────────────────────────────────────────────────────────────

/**
 * Prefix anything a spreadsheet would evaluate, so an employee name of
 * "=cmd|..." cannot become a CSV-injection payload. Same rule as the
 * attendance report and the onboarding and offboarding exports.
 */
const cell = (v) => {
  const s = String(v ?? '');
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return `"${safe.replace(/"/g, '""')}"`;
};

function sendCsv(res, name, header, rows) {
  const lines = [header.map(cell).join(',')];
  for (const row of rows) lines.push(row.map(cell).join(','));
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="${name}-${dt.dateKey(new Date())}.csv"`
  );
  res.send(`﻿${lines.join('\r\n')}\r\n`);
}

/** Every matching row, not the current page — an export of page 1 of 7 is a trap. */
async function allPages(fetcher, query) {
  const rows = [];
  // 50 x 200 is a 10,000-row ceiling; past that the export is the wrong tool.
  for (let page = 1; page <= 50; page += 1) {
    // eslint-disable-next-line no-await-in-loop
    const payload = await fetcher({ ...query, page, limit: 200 });
    rows.push(...payload.data);
    if (page >= payload.meta.pages) break;
  }
  return rows;
}

/** GET /api/payroll/structures.csv */
const exportStructures = asyncHandler(async (req, res) => {
  const rows = await allPages(fetchStructurePage, req.query);
  sendCsv(
    res,
    'salary-structures',
    [
      'Structure', 'Employee ID', 'Employee', 'Department', 'Designation', 'Status',
      'Effective From', 'Effective To', 'Currency', 'Basic', 'HRA', 'Conveyance',
      'Medical', 'Special Allowance', 'Other Allowance', 'Gross Monthly',
      'PF (employee)', 'ESI (employee)', 'Professional Tax', 'Income Tax',
      'Other Deduction', 'Deductions Monthly', 'Net Monthly',
      'PF (employer)', 'ESI (employer)', 'CTC Monthly', 'CTC Annual',
    ],
    rows.map((r) => [
      r.structureCode, r.employee?.employeeId || '', r.employee?.name || '',
      r.employee?.department || '', r.employee?.designation || '', r.status,
      r.effectiveFrom || '', r.effectiveTo || '', r.currency,
      r.basic, r.hra, r.conveyance, r.medical, r.specialAllowance, r.otherAllowance,
      r.totals.gross, r.pfEmployee, r.esiEmployee, r.professionalTax, r.incomeTax,
      r.otherDeduction, r.totals.deductions, r.totals.net,
      r.pfEmployer, r.esiEmployer, r.totals.ctcMonthly, r.totals.ctcAnnual,
    ])
  );
});

/** GET /api/payroll/runs.csv */
const exportRuns = asyncHandler(async (req, res) => {
  const rows = await allPages(fetchRunPage, req.query);
  sendCsv(
    res,
    'payroll-runs',
    [
      'Run', 'Period', 'Status', 'Pay Date', 'Payment Mode', 'Currency',
      'Employees', 'Gross', 'Deductions', 'Net', 'Drafts', 'Finalised', 'Paid',
      'Sent', 'Failed', 'Opened On',
    ],
    rows.map((r) => [
      r.runCode, r.periodLabel, r.status, r.payDate || '', r.paymentMode, r.currency,
      r.totals.employees, r.totals.gross, r.totals.deductions, r.totals.net,
      r.payslipCounts?.draft ?? 0, r.payslipCounts?.finalized ?? 0, r.payslipCounts?.paid ?? 0,
      r.distributionCounts?.sent ?? 0, r.distributionCounts?.failed ?? 0,
      new Date(r.createdAt).toISOString().slice(0, 10),
    ])
  );
});

/** GET /api/payroll/payslips.csv — the register a bank or an auditor asks for. */
const exportPayslips = asyncHandler(async (req, res) => {
  const rows = await allPages(fetchPayslipPage, req.query);
  sendCsv(
    res,
    'payslips',
    [
      'Payslip No', 'Period', 'Employee ID', 'Employee', 'Department', 'Designation',
      'Working Days', 'Paid Days', 'LOP Days', 'Unmarked Days',
      'Basic', 'HRA', 'Conveyance', 'Medical', 'Special Allowance', 'Other Allowance',
      'Overtime', 'Bonus', 'Arrears', 'Reimbursements', 'Gross Earnings',
      'PF', 'ESI', 'Professional Tax', 'Income Tax', 'Loan Recovery',
      'LOP Deduction', 'Other Deduction', 'Total Deductions', 'Net Pay',
      'Status', 'Payment Mode', 'Payment Reference', 'Paid On', 'Delivery',
    ],
    rows.map((r) => [
      r.payslipNo, r.periodLabel, r.employeeId, r.employeeName, r.department, r.designation,
      r.attendance.workingDays, r.attendance.paidDays, r.attendance.lopDays,
      r.attendance.unmarkedDays,
      r.earnings.basic, r.earnings.hra, r.earnings.conveyance, r.earnings.medical,
      r.earnings.specialAllowance, r.earnings.otherAllowance, r.earnings.overtime,
      r.earnings.bonus, r.earnings.arrears, r.earnings.reimbursements, r.totals.gross,
      r.deductions.pfEmployee, r.deductions.esiEmployee, r.deductions.professionalTax,
      r.deductions.incomeTax, r.deductions.loanRecovery, r.deductions.lopDeduction,
      r.deductions.otherDeduction, r.totals.deductions, r.totals.net,
      r.status, r.paymentMode, r.paymentReference || '', r.paidOn || '', r.distributionStatus,
    ])
  );
});

/** GET /api/payroll/logs.csv */
const exportLogs = asyncHandler(async (req, res) => {
  const rows = await allPages(fetchLogPage, req.query);
  sendCsv(
    res,
    'payroll-distribution',
    [
      'When', 'Run', 'Period', 'Employee ID', 'Employee', 'Channel', 'Status',
      'Recipient', 'Provider', 'Attempts', 'Error', 'Requested By',
    ],
    rows.map((r) => [
      new Date(r.createdAt).toISOString(),
      r.payrollRun?.runCode || '', r.periodLabel,
      r.employeeId, r.employeeName, r.channel, r.status,
      r.recipient, r.provider, r.attempts, r.error, r.requestedBy?.name || '',
    ])
  );
});

module.exports = {
  schemas: {
    createStructureSchema,
    updateStructureSchema,
    structureStatusSchema,
    structureListSchema,
    createRunSchema,
    updateRunSchema,
    runStatusSchema,
    generateSchema,
    runListSchema,
    payslipListSchema,
    updatePayslipSchema,
    payslipStatusSchema,
    distributeSchema,
    logListSchema,
  },
  constants: {
    STRUCTURE_STATUSES,
    RUN_STATUSES,
    PAYSLIP_STATUSES,
    PAYMENT_MODES,
    CHANNELS,
    LOG_STATUSES,
    RUN_FLOW,
    EARNING_FIELDS,
    DEDUCTION_FIELDS,
  },
  /**
   * The pure functions, exported for scripts/supabase-contract-test.js. They
   * hold the judgements this module turns on — what counts as loss of pay,
   * what a day of it costs, and what stops a run being approved — and each is
   * worth asserting directly rather than only through an HTTP round trip.
   */
  internals: {
    attendanceDays,
    lopDeductionFor,
    runBlockers,
    runWarnings,
    periodBounds,
    periodLabel,
  },

  listStructures,
  getStructure,
  createStructure,
  updateStructure,
  setStructureStatus,
  removeStructure,
  exportStructures,

  listRuns,
  getRun,
  createRun,
  updateRun,
  generatePayslips,
  setRunStatus,
  removeRun,
  distributeRun,
  exportRuns,

  listPayslips,
  getPayslip,
  updatePayslip,
  setPayslipStatus,
  distributePayslip,
  exportPayslips,

  listLogs,
  exportLogs,

  stats,
};
