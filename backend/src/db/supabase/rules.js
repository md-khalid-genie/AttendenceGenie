'use strict';

/**
 * Mongoose's string setters and validators, reproduced for the Supabase layer.
 *
 * Postgres already enforces everything structural — NOT NULL, the enum CHECK
 * constraints, uniqueness, foreign keys — and those come back translated by
 * client.js. What it cannot do is Mongoose's *field* behaviour:
 *
 *   trim        '  GR-1001 ' -> 'GR-1001'
 *   uppercase   'gr-1001'    -> 'GR-1001'
 *   lowercase   'Admin@X.com'-> 'admin@x.com'
 *   maxlength / minlength / match
 *
 * The casing rules are not cosmetic. `employeeId` is uppercased and `email`
 * is lowercased on the way in, and both are uniquely indexed and looked up by
 * exact value — so without this a user created as "Admin@genierealty.co"
 * could never sign in again, and 'gr-1001' and 'GR-1001' would both be
 * accepted as separate employees.
 *
 * Only fields that actually carry one of those options in src/models/*.js are
 * listed. Anything absent is passed through untouched.
 */

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const OPTIONAL_EMAIL_RE = /^$|^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MOBILE_RE = /^\d{10,15}$/;
// A candidate often has no number on file at the document-collection stage.
const OPTIONAL_MOBILE_RE = /^$|^\d{10,15}$/;

const rules = {
  User: {
    name: { trim: true, maxlength: 120 },
    email: { trim: true, lowercase: true, match: [EMAIL_RE, 'Invalid email address'] },
    password: { minlength: 8 },
  },

  Employee: {
    employeeId: { trim: true, uppercase: true, maxlength: 32 },
    name: { trim: true, maxlength: 120 },
    mobile: {
      trim: true,
      match: [MOBILE_RE, 'Mobile must be 10-15 digits with no spaces or symbols'],
    },
    email: { trim: true, lowercase: true, match: [OPTIONAL_EMAIL_RE, 'Invalid email address'] },
    department: { trim: true },
    designation: { trim: true },
  },

  OfficeLocation: {
    name: { trim: true, maxlength: 120 },
    address: { trim: true },
  },

  Shift: {
    name: { trim: true, maxlength: 80 },
    startTime: { match: [TIME_RE, 'startTime must be HH:mm in 24-hour format'] },
    endTime: { match: [TIME_RE, 'endTime must be HH:mm in 24-hour format'] },
  },

  QrCode: {
    sessionLabel: { trim: true, maxlength: 80 },
  },

  BackgroundReference: {
    name: { trim: true, maxlength: 120 },
    description: { trim: true },
  },

  LeaveRequest: {
    reason: { trim: true, maxlength: 1000 },
  },

  AttendanceCorrection: {
    reason: { trim: true, maxlength: 1000 },
  },

  Holiday: {
    name: { trim: true, maxlength: 120 },
  },

  /**
   * Candidate email is the pipeline's unique key and is looked up by exact
   * value, so the lowercase setter is load-bearing here for the same reason it
   * is on User: 'Priya@x.com' entered twice must collide rather than open a
   * second pipeline for the same person.
   */
  OnboardingCandidate: {
    name: { trim: true, maxlength: 120 },
    email: { trim: true, lowercase: true, match: [EMAIL_RE, 'Invalid email address'] },
    mobile: {
      trim: true,
      match: [OPTIONAL_MOBILE_RE, 'Mobile must be 10-15 digits with no spaces or symbols'],
    },
    department: { trim: true },
    designation: { trim: true },
    notes: { trim: true, maxlength: 2000 },
  },

  OnboardingDocument: {
    label: { trim: true, maxlength: 160 },
    reviewNote: { trim: true, maxlength: 1000 },
  },

  BackgroundCheck: {
    vendor: { trim: true, maxlength: 120 },
    referenceNo: { trim: true, maxlength: 120 },
    findings: { trim: true, maxlength: 2000 },
  },

  OrientationTask: {
    title: { trim: true, maxlength: 160 },
    owner: { trim: true, maxlength: 80 },
    note: { trim: true, maxlength: 1000 },
  },

  /**
   * Offboarding. `exitCode` is uppercased for the same reason `employeeId`
   * is: the admin UI searches by it and it is unique, so 'exit-1001' and
   * 'EXIT-1001' must not be able to exist as two different exits.
   */
  ExitRequest: {
    exitCode: { trim: true, uppercase: true, maxlength: 32 },
    reason: { trim: true, maxlength: 2000 },
    decisionNote: { trim: true, maxlength: 1000 },
    exitInterviewNotes: { trim: true, maxlength: 4000 },
    notes: { trim: true, maxlength: 2000 },
  },

  ExitClearance: {
    assetsPending: { trim: true, maxlength: 1000 },
    remarks: { trim: true, maxlength: 2000 },
  },

  ExitDocument: {
    referenceNo: { trim: true, uppercase: true, maxlength: 64 },
    revokeReason: { trim: true, maxlength: 1000 },
    notes: { trim: true, maxlength: 1000 },
  },

  ExitSettlement: {
    currency: { trim: true, uppercase: true, maxlength: 8 },
    paymentReference: { trim: true, maxlength: 120 },
    remarks: { trim: true, maxlength: 2000 },
  },

  SalaryStructure: {
    // Uppercased for the same reason employeeId is: it is searched by exact
    // value, so 'sal-1001' and 'SAL-1001' must not become two structures.
    structureCode: { trim: true, uppercase: true, maxlength: 32 },
    currency: { trim: true, uppercase: true, maxlength: 8 },
    notes: { trim: true, maxlength: 2000 },
  },

  PayrollRun: {
    runCode: { trim: true, uppercase: true, maxlength: 32 },
    label: { trim: true, maxlength: 120 },
    currency: { trim: true, uppercase: true, maxlength: 8 },
    notes: { trim: true, maxlength: 2000 },
    cancelReason: { trim: true, maxlength: 1000 },
  },

  Payslip: {
    payslipNo: { trim: true, uppercase: true, maxlength: 48 },
    employeeId: { trim: true, uppercase: true, maxlength: 32 },
    employeeName: { trim: true, maxlength: 120 },
    department: { trim: true, maxlength: 80 },
    designation: { trim: true, maxlength: 120 },
    paymentReference: { trim: true, maxlength: 120 },
    remarks: { trim: true, maxlength: 2000 },
  },

  DistributionLog: {
    employeeId: { trim: true, uppercase: true, maxlength: 32 },
    employeeName: { trim: true, maxlength: 120 },
    // Not lowercased: this records the address that was actually used, and
    // rewriting it would hide a mis-addressed send rather than evidence it.
    recipient: { trim: true, maxlength: 200 },
    subject: { trim: true, maxlength: 200 },
    provider: { trim: true, maxlength: 40 },
    error: { trim: true, maxlength: 1000 },
  },
};

/**
 * The shape src/middleware/error.js already turns into a 422
 * VALIDATION_FAILED with per-field messages, so a rule broken here produces
 * byte-identical output to the same rule broken under Mongoose.
 */
function validationError(errors) {
  const err = new Error('Validation failed');
  err.name = 'ValidationError';
  err.errors = Object.fromEntries(
    Object.entries(errors).map(([field, message]) => [field, { message }])
  );
  return err;
}

/**
 * Applies the setters to `doc` in place and throws if a validator fails.
 *
 * Mutating rather than returning a copy is deliberate: Mongoose casts on
 * assignment, so the caller's document reflects the stored value afterwards.
 * Only string fields that are actually present are touched — an absent field
 * is left to Postgres' NOT NULL and the controller's own checks, exactly as
 * an absent field is left to Mongoose's `required`.
 *
 * @param {string} modelName
 * @param {Record<string, unknown>} doc
 */
function applyRules(modelName, doc) {
  const spec = rules[modelName];
  if (!spec || !doc) return doc;

  const errors = {};

  for (const [field, rule] of Object.entries(spec)) {
    let value = doc[field];
    if (typeof value !== 'string') continue;

    if (rule.trim) value = value.trim();
    if (rule.uppercase) value = value.toUpperCase();
    if (rule.lowercase) value = value.toLowerCase();
    doc[field] = value;

    if (rule.maxlength != null && value.length > rule.maxlength) {
      errors[field] =
        `${field} is longer than the maximum allowed length (${rule.maxlength}).`;
    } else if (rule.minlength != null && value.length < rule.minlength) {
      errors[field] =
        `${field} is shorter than the minimum allowed length (${rule.minlength}).`;
    } else if (rule.match && !rule.match[0].test(value)) {
      errors[field] = rule.match[1];
    }
  }

  if (Object.keys(errors).length) throw validationError(errors);
  return doc;
}

module.exports = { applyRules, rules, validationError };
