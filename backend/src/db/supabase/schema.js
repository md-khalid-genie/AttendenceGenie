'use strict';

/**
 * The bridge between the application's Mongoose vocabulary and the Postgres
 * tables.
 *
 * Every model lists:
 *   table     the Postgres table
 *   fields    appField -> column. Anything not listed is passed through
 *             unchanged, so adding a column that already matches needs no
 *             entry here.
 *   refs      appField -> model it points at, used to resolve .populate()
 *   defaults  applied on insert, reproducing Mongoose schema defaults
 *   hidden    columns never selected unless explicitly asked for, mirroring
 *             Mongoose's `select: false`
 *
 * Keeping this in one file means a column rename is one edit, not a hunt
 * through thirteen controllers.
 */

const schema = {
  User: {
    table: 'users',
    fields: { _id: 'id', employee: 'employee_id_ref' },
    refs: { employee: 'Employee' },
    hidden: ['password'],
    defaults: { role: 'employee', is_active: true },
  },

  Employee: {
    table: 'employees',
    fields: {
      _id: 'id',
      employeeId: 'employee_id',
      officeLocation: 'office_location_id',
      shift: 'shift_id',
      user: 'user_id',
    },
    refs: { officeLocation: 'OfficeLocation', shift: 'Shift', user: 'User' },
    defaults: { is_active: true, department: 'General' },
  },

  OfficeLocation: {
    table: 'office_locations',
    fields: { _id: 'id', createdBy: 'created_by' },
    refs: { createdBy: 'User' },
    defaults: { is_active: true, timezone: 'Asia/Kolkata' },
  },

  Shift: {
    table: 'shifts',
    fields: { _id: 'id' },
    refs: {},
    defaults: { is_active: true, is_default: false, grace_minutes: 15 },
  },

  Attendance: {
    table: 'attendance',
    fields: {
      _id: 'id',
      employee: 'employee_id',
      // The denormalised business identifier, distinct from the row's FK.
      employeeId: 'employee_code',
      officeLocation: 'office_location_id',
      shift: 'shift_id',
      createdByAdmin: 'created_by_admin',
    },
    refs: {
      employee: 'Employee',
      officeLocation: 'OfficeLocation',
      shift: 'Shift',
      reviewedBy: 'User',
      createdByAdmin: 'User',
    },
    // Embedded punches, carried verbatim so API responses do not change.
    json: ['clockIn', 'clockOut'],
    defaults: {
      status: 'present',
      verification_status: 'verified',
      working_minutes: 0,
      late_by_minutes: 0,
    },
  },

  QrCode: {
    table: 'qr_codes',
    fields: { _id: 'id', officeLocation: 'office_location_id' },
    refs: { officeLocation: 'OfficeLocation', createdBy: 'User', revokedBy: 'User' },
    json: ['usages'],
    hidden: ['token'],
    defaults: {
      purpose: 'both',
      is_active: true,
      is_permanent: false,
      single_use_per_employee: true,
      max_scans: 0,
      scan_count: 0,
      usages: [],
    },
  },

  OtpVerification: {
    table: 'otp_verifications',
    fields: { _id: 'id', employee: 'employee_id', qrCode: 'qr_code_id' },
    refs: { employee: 'Employee', qrCode: 'QrCode' },
    hidden: ['otp_hash'],
    defaults: { purpose: 'attendance', attempts: 0, verified: false, request_ip: '' },
  },

  BackgroundReference: {
    table: 'background_references',
    fields: { _id: 'id', officeLocation: 'office_location_id' },
    refs: { officeLocation: 'OfficeLocation', uploadedBy: 'User' },
    json: ['fingerprint'],
    defaults: { is_active: true, description: '' },
  },

  LeaveRequest: {
    table: 'leave_requests',
    fields: { _id: 'id', employee: 'employee_id', employeeId: 'employee_code' },
    refs: { employee: 'Employee', reviewedBy: 'User' },
    defaults: { status: 'pending', review_note: '' },
  },

  AttendanceCorrection: {
    table: 'attendance_corrections',
    fields: {
      _id: 'id',
      employee: 'employee_id',
      employeeId: 'employee_code',
      attendance: 'attendance_id',
    },
    refs: { employee: 'Employee', attendance: 'Attendance', reviewedBy: 'User' },
    defaults: { status: 'pending', review_note: '' },
  },

  Holiday: {
    table: 'holidays',
    fields: { _id: 'id', officeLocation: 'office_location_id', createdBy: 'created_by' },
    refs: { officeLocation: 'OfficeLocation', createdBy: 'User' },
    defaults: { type: 'public', description: '' },
  },

  /**
   * Onboarding. A candidate is not an employee — `employee` stays null until
   * the pipeline completes and the record is converted, so every queue filter
   * is `employee: null`.
   */
  OnboardingCandidate: {
    table: 'onboarding_candidates',
    fields: {
      _id: 'id',
      officeLocation: 'office_location_id',
      employee: 'employee_id',
      createdBy: 'created_by',
    },
    refs: { officeLocation: 'OfficeLocation', employee: 'Employee', createdBy: 'User' },
    defaults: {
      department: 'General',
      source: 'direct',
      stage: 'documents',
      status: 'pending',
      notes: '',
    },
  },

  OnboardingDocument: {
    table: 'onboarding_documents',
    fields: { _id: 'id', candidate: 'candidate_id' },
    // Two refs into users; model.js hints the embed with the FK column so
    // PostgREST does not refuse it as ambiguous.
    refs: {
      candidate: 'OnboardingCandidate',
      reviewedBy: 'User',
      uploadedBy: 'User',
    },
    defaults: { status: 'pending', label: '', review_note: '', mime: '', size_bytes: 0 },
  },

  BackgroundCheck: {
    table: 'onboarding_background_checks',
    fields: { _id: 'id', candidate: 'candidate_id' },
    refs: { candidate: 'OnboardingCandidate', reviewedBy: 'User' },
    defaults: { status: 'pending', vendor: '', reference_no: '', findings: '' },
  },

  OrientationTask: {
    table: 'onboarding_orientation_tasks',
    fields: { _id: 'id', candidate: 'candidate_id' },
    refs: { candidate: 'OnboardingCandidate', completedBy: 'User' },
    defaults: { status: 'pending', title: '', owner: '', note: '' },
  },

  AuditLog: {
    table: 'audit_logs',
    fields: { _id: 'id' },
    refs: { actor: 'User' },
    json: ['meta'],
    defaults: {
      actor_name: 'system',
      actor_role: 'system',
      outcome: 'success',
      meta: {},
      ip: '',
      user_agent: '',
    },
  },
};

const snake = (s) => s.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
const camel = (s) => s.replace(/_([a-z])/g, (_, c) => c.toUpperCase());

/** App field name -> Postgres column. */
function toColumn(model, field) {
  const map = schema[model]?.fields || {};
  if (map[field]) return map[field];
  return snake(field);
}

/**
 * Postgres column -> app field name.
 *
 * The explicit map is reversed first so that deliberately divergent names
 * (employee_code -> employeeId) win over the automatic camelCase rule, which
 * would otherwise produce employeeCode and silently change API responses.
 */
function toField(model, column) {
  const map = schema[model]?.fields || {};
  for (const [field, col] of Object.entries(map)) {
    if (col === column) return field;
  }
  return camel(column);
}

module.exports = { schema, toColumn, toField, snake, camel };
