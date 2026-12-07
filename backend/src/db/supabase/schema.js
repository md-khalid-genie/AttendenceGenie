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

  /**
   * Offboarding. Mirrors the onboarding block above, with one difference that
   * matters: `employee` is never null here. An exit always belongs to someone
   * who currently works for the company.
   */
  ExitRequest: {
    table: 'exit_requests',
    fields: {
      _id: 'id',
      employee: 'employee_id',
      decidedBy: 'decided_by',
      createdBy: 'created_by',
    },
    refs: { employee: 'Employee', decidedBy: 'User', createdBy: 'User' },
    defaults: {
      exit_type: 'resignation',
      reason: '',
      status: 'pending',
      stage: 'request',
      notice_period_days: 0,
      notice_waived: false,
      exit_interview_done: false,
      exit_interview_notes: '',
      decision_note: '',
      notes: '',
    },
    // rehire_eligible is deliberately absent: null means "not yet judged",
    // which is not the same answer as false.
  },

  ExitClearance: {
    table: 'exit_clearances',
    fields: { _id: 'id', exitRequest: 'exit_request_id', clearedBy: 'cleared_by' },
    refs: { exitRequest: 'ExitRequest', clearedBy: 'User' },
    defaults: { status: 'pending', dues_amount: 0, assets_pending: '', remarks: '' },
  },

  ExitDocument: {
    table: 'exit_documents',
    // Two refs into users, so model.js hints each embed with its FK column.
    fields: {
      _id: 'id',
      exitRequest: 'exit_request_id',
      issuedBy: 'issued_by',
      uploadedBy: 'uploaded_by',
    },
    refs: { exitRequest: 'ExitRequest', issuedBy: 'User', uploadedBy: 'User' },
    defaults: {
      status: 'pending',
      reference_no: '',
      mime: '',
      size_bytes: 0,
      revoke_reason: '',
      notes: '',
    },
  },

  ExitSettlement: {
    table: 'exit_settlements',
    fields: {
      _id: 'id',
      exitRequest: 'exit_request_id',
      computedBy: 'computed_by',
      approvedBy: 'approved_by',
    },
    refs: { exitRequest: 'ExitRequest', computedBy: 'User', approvedBy: 'User' },
    /**
     * gross_amount, total_deductions and net_amount are GENERATED columns in
     * 008_offboarding.sql and are missing from this list on purpose: naming
     * them here would put them in every insert row and Postgres rejects a
     * write to a generated column. They come back on read like any other.
     */
    defaults: {
      status: 'pending',
      currency: 'INR',
      pending_salary: 0,
      leave_encashment: 0,
      bonus: 0,
      gratuity: 0,
      other_earnings: 0,
      notice_recovery: 0,
      asset_recovery: 0,
      advance_recovery: 0,
      other_deductions: 0,
      payment_reference: '',
      remarks: '',
    },
  },

  /**
   * Payroll. Every total on these four tables is a GENERATED column in
   * 009_payroll.sql, so none of them appears in `defaults` — naming one here
   * would put it in the insert row and Postgres rejects a write to a
   * generated column. They come back on read like any other field.
   */
  SalaryStructure: {
    table: 'salary_structures',
    fields: {
      _id: 'id',
      employee: 'employee_id',
      approvedBy: 'approved_by',
      createdBy: 'created_by',
    },
    refs: { employee: 'Employee', approvedBy: 'User', createdBy: 'User' },
    defaults: {
      status: 'draft',
      currency: 'INR',
      pay_frequency: 'monthly',
      basic: 0,
      hra: 0,
      conveyance: 0,
      medical: 0,
      special_allowance: 0,
      other_allowance: 0,
      pf_employee: 0,
      esi_employee: 0,
      professional_tax: 0,
      income_tax: 0,
      other_deduction: 0,
      pf_employer: 0,
      esi_employer: 0,
      notes: '',
    },
  },

  PayrollRun: {
    table: 'payroll_runs',
    fields: {
      _id: 'id',
      generatedBy: 'generated_by',
      approvedBy: 'approved_by',
      paidBy: 'paid_by',
      createdBy: 'created_by',
    },
    refs: { generatedBy: 'User', approvedBy: 'User', paidBy: 'User', createdBy: 'User' },
    // period_key is generated from period_year/period_month; it is read-only.
    defaults: {
      status: 'draft',
      label: '',
      payment_mode: 'bank_transfer',
      currency: 'INR',
      employee_count: 0,
      total_gross: 0,
      total_deductions: 0,
      total_net: 0,
      notes: '',
      cancel_reason: '',
    },
  },

  Payslip: {
    table: 'payslips',
    fields: {
      _id: 'id',
      payrollRun: 'payroll_run_id',
      employee: 'employee_id',
      salaryStructure: 'salary_structure_id',
      // The denormalised business identifier, as on `attendance`.
      employeeId: 'employee_code',
      finalizedBy: 'finalized_by',
    },
    refs: {
      payrollRun: 'PayrollRun',
      employee: 'Employee',
      salaryStructure: 'SalaryStructure',
      finalizedBy: 'User',
    },
    defaults: {
      employee_code: '',
      employee_name: '',
      department: '',
      designation: '',
      working_days: 0,
      paid_days: 0,
      lop_days: 0,
      unmarked_days: 0,
      basic: 0,
      hra: 0,
      conveyance: 0,
      medical: 0,
      special_allowance: 0,
      other_allowance: 0,
      overtime: 0,
      bonus: 0,
      arrears: 0,
      reimbursements: 0,
      pf_employee: 0,
      esi_employee: 0,
      professional_tax: 0,
      income_tax: 0,
      loan_recovery: 0,
      lop_deduction: 0,
      other_deduction: 0,
      pf_employer: 0,
      esi_employer: 0,
      status: 'draft',
      is_adjusted: false,
      payment_mode: 'bank_transfer',
      payment_reference: '',
      distribution_status: 'not_sent',
      remarks: '',
    },
  },

  DistributionLog: {
    table: 'payroll_distribution_logs',
    fields: {
      _id: 'id',
      payrollRun: 'payroll_run_id',
      payslip: 'payslip_id',
      employee: 'employee_id',
      employeeId: 'employee_code',
      requestedBy: 'requested_by',
    },
    refs: {
      payrollRun: 'PayrollRun',
      payslip: 'Payslip',
      employee: 'Employee',
      requestedBy: 'User',
    },
    defaults: {
      employee_code: '',
      employee_name: '',
      channel: 'email',
      status: 'pending',
      recipient: '',
      subject: '',
      provider: '',
      attempts: 1,
      error: '',
    },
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
