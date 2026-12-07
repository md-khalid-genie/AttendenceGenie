/** Presentation helpers shared across dashboards. No business logic here. */

export const STATUS_LABELS = {
  present: 'Present',
  late: 'Late',
  half_day: 'Half Day',
  absent: 'Absent',
  on_leave: 'On Leave',
  upcoming: 'Upcoming',
  weekly_off: 'Weekly Off',
};

export const STATUS_BADGE = {
  present: 'badge-success',
  late: 'badge-warning',
  half_day: 'badge-warning',
  absent: 'badge-danger',
  on_leave: 'badge-info',
  upcoming: 'badge-neutral',
  weekly_off: 'badge-neutral',
};

export const VERIFICATION_LABELS = {
  verified: 'Verified',
  pending_review: 'Pending Review',
  failed: 'Failed',
  rejected: 'Rejected',
  skipped: 'Not Enforced',
};

export const VERIFICATION_BADGE = {
  verified: 'badge-success',
  pending_review: 'badge-warning',
  failed: 'badge-danger',
  rejected: 'badge-danger',
  skipped: 'badge-neutral',
};

export const LEAVE_TYPE_LABELS = {
  casual: 'Casual Leave',
  sick: 'Sick Leave',
  earned: 'Earned Leave',
  unpaid: 'Unpaid Leave',
  comp_off: 'Comp Off',
  maternity: 'Maternity Leave',
};

/* ── Onboarding ─────────────────────────────────────────────────────────── */

export const ONBOARDING_STAGE_LABELS = {
  documents: 'Document Verification',
  background: 'Background Check',
  orientation: 'Orientation',
  completed: 'Completed',
};

export const ONBOARDING_STATUS_LABELS = {
  pending: 'Not Started',
  in_progress: 'In Progress',
  verified: 'Verified',
  rejected: 'Rejected',
  on_hold: 'On Hold',
  withdrawn: 'Withdrawn',
};

export const ONBOARDING_STATUS_BADGE = {
  pending: 'badge-neutral',
  in_progress: 'badge-info',
  verified: 'badge-success',
  rejected: 'badge-danger',
  on_hold: 'badge-warning',
  withdrawn: 'badge-neutral',
};

export const DOC_TYPE_LABELS = {
  aadhaar: 'Aadhaar Card',
  pan: 'PAN Card',
  passport: 'Passport',
  photo: 'Passport Photo',
  resume: 'Resume / CV',
  offer_letter: 'Signed Offer Letter',
  education: 'Education Certificate',
  experience: 'Experience Letter',
  relieving_letter: 'Relieving Letter',
  bank: 'Bank Account Proof',
  address_proof: 'Address Proof',
  police_verification: 'Police Verification',
  medical: 'Medical Certificate',
  other: 'Other',
};

export const DOC_STATUS_LABELS = {
  pending: 'Awaiting Review',
  verified: 'Verified',
  rejected: 'Rejected',
  resubmit: 'Resubmission Needed',
};

export const DOC_STATUS_BADGE = {
  pending: 'badge-warning',
  verified: 'badge-success',
  rejected: 'badge-danger',
  resubmit: 'badge-info',
};

export const CHECK_TYPE_LABELS = {
  identity: 'Identity',
  address: 'Address',
  employment: 'Previous Employment',
  education: 'Education',
  criminal: 'Criminal Record',
  reference: 'Reference',
  credit: 'Credit',
  medical: 'Medical',
};

export const CHECK_STATUS_LABELS = {
  pending: 'Not Started',
  in_progress: 'In Progress',
  clear: 'Clear',
  flagged: 'Flagged',
  failed: 'Failed',
  not_required: 'Not Required',
};

export const CHECK_STATUS_BADGE = {
  pending: 'badge-neutral',
  in_progress: 'badge-info',
  clear: 'badge-success',
  flagged: 'badge-warning',
  failed: 'badge-danger',
  not_required: 'badge-neutral',
};

/** The rolled-up verdict across all of a candidate's checks. */
export const CHECK_VERDICT_LABELS = {
  pending: 'Not Started',
  in_progress: 'Running',
  clear: 'All Clear',
  flagged: 'Needs Decision',
  failed: 'Failed',
};

export const CHECK_VERDICT_BADGE = {
  pending: 'badge-neutral',
  in_progress: 'badge-info',
  clear: 'badge-success',
  flagged: 'badge-warning',
  failed: 'badge-danger',
};

export const TASK_LABELS = {
  welcome_session: 'Welcome Session',
  hr_policies: 'HR Policies',
  code_of_conduct: 'Code of Conduct',
  it_setup: 'IT Setup',
  email_account: 'Email & Access',
  id_card: 'ID Card',
  workplace_tour: 'Workplace Tour',
  safety_training: 'Safety Training',
  team_introduction: 'Team Introduction',
  payroll_setup: 'Payroll Setup',
  attendance_training: 'Attendance Briefing',
  probation_brief: 'Probation Briefing',
};

export const TASK_STATUS_LABELS = {
  pending: 'Pending',
  scheduled: 'Scheduled',
  completed: 'Completed',
  skipped: 'Skipped',
};

export const TASK_STATUS_BADGE = {
  pending: 'badge-neutral',
  scheduled: 'badge-info',
  completed: 'badge-success',
  skipped: 'badge-warning',
};

export const CANDIDATE_SOURCE_LABELS = {
  direct: 'Direct',
  referral: 'Referral',
  agency: 'Agency',
  campus: 'Campus',
  internal: 'Internal',
};

/** 12345678 -> '12.1 MB'. Document sizes, so a 0 is worth showing as 0 KB. */
export function formatBytes(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n < 0) return '—';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

// ── Offboarding ──────────────────────────────────────────────────────────

export const EXIT_TYPE_LABELS = {
  resignation: 'Resignation',
  termination: 'Termination',
  retirement: 'Retirement',
  end_of_contract: 'End of Contract',
  absconding: 'Absconding',
  layoff: 'Layoff',
};

export const EXIT_STATUS_LABELS = {
  pending: 'Pending Approval',
  approved: 'Approved',
  rejected: 'Rejected',
  withdrawn: 'Withdrawn',
  completed: 'Completed',
};

export const EXIT_STATUS_BADGE = {
  pending: 'badge-warning',
  approved: 'badge-info',
  rejected: 'badge-danger',
  withdrawn: 'badge-neutral',
  completed: 'badge-success',
};

export const EXIT_STAGE_LABELS = {
  request: 'Exit Request',
  clearance: 'No Dues Clearance',
  documents: 'Letters',
  settlement: 'Full & Final',
  completed: 'Completed',
};

export const CLEARANCE_DEPT_LABELS = {
  it: 'IT & Assets',
  finance: 'Finance',
  hr: 'Human Resources',
  admin: 'Admin & Facilities',
  reporting_manager: 'Reporting Manager',
  projects: 'Projects / Delivery',
  security: 'Security',
};

export const CLEARANCE_STATUS_LABELS = {
  pending: 'Not Started',
  in_progress: 'In Progress',
  cleared: 'Cleared',
  blocked: 'Blocked',
  not_applicable: 'Not Applicable',
};

export const CLEARANCE_STATUS_BADGE = {
  pending: 'badge-neutral',
  in_progress: 'badge-info',
  cleared: 'badge-success',
  blocked: 'badge-danger',
  not_applicable: 'badge-neutral',
};

/** Exit paperwork. Kept apart from DOC_TYPE_LABELS, which is onboarding's. */
export const EXIT_DOC_TYPE_LABELS = {
  relieving_letter: 'Relieving Letter',
  experience_letter: 'Experience Letter',
  service_certificate: 'Service Certificate',
  noc: 'No Objection Certificate',
  settlement_statement: 'Settlement Statement',
  resignation_letter: 'Resignation Letter',
  handover_note: 'Handover Note',
  other: 'Other',
};

export const EXIT_DOC_STATUS_LABELS = {
  pending: 'Not Issued',
  issued: 'Issued',
  revoked: 'Revoked',
  not_applicable: 'Not Applicable',
};

export const EXIT_DOC_STATUS_BADGE = {
  pending: 'badge-warning',
  issued: 'badge-success',
  revoked: 'badge-danger',
  not_applicable: 'badge-neutral',
};

export const SETTLEMENT_STATUS_LABELS = {
  pending: 'Not Started',
  computed: 'Computed',
  approved: 'Approved',
  paid: 'Paid',
  on_hold: 'On Hold',
};

export const SETTLEMENT_STATUS_BADGE = {
  pending: 'badge-neutral',
  computed: 'badge-info',
  approved: 'badge-info',
  paid: 'badge-success',
  on_hold: 'badge-warning',
};

/**
 * Money, in the Indian grouping the rest of the product uses (1,20,000 not
 * 120,000). A settlement line is never rendered as a bare number: an amount
 * without its currency is how a rupee figure gets read as dollars.
 */
export function formatMoney(amount, currency = 'INR') {
  const n = Number(amount);
  if (!Number.isFinite(n)) return '—';
  try {
    return new Intl.NumberFormat('en-IN', {
      style: 'currency',
      currency,
      minimumFractionDigits: 0,
      maximumFractionDigits: 2,
    }).format(n);
  } catch {
    // An unknown currency code must not take the page down with it.
    return `${currency} ${n.toLocaleString('en-IN')}`;
  }
}

// ── Payroll ──────────────────────────────────────────────────────────────

export const STRUCTURE_STATUS_LABELS = {
  draft: 'Draft',
  active: 'Active',
  superseded: 'Superseded',
  archived: 'Archived',
};

export const STRUCTURE_STATUS_BADGE = {
  draft: 'badge-neutral',
  active: 'badge-success',
  superseded: 'badge-info',
  archived: 'badge-neutral',
};

export const RUN_STATUS_LABELS = {
  draft: 'Draft',
  processing: 'Processing',
  review: 'In Review',
  approved: 'Approved',
  paid: 'Paid',
  cancelled: 'Cancelled',
};

export const RUN_STATUS_BADGE = {
  draft: 'badge-neutral',
  processing: 'badge-info',
  review: 'badge-warning',
  approved: 'badge-info',
  paid: 'badge-success',
  cancelled: 'badge-danger',
};

export const PAYSLIP_STATUS_LABELS = {
  draft: 'Draft',
  finalized: 'Finalised',
  paid: 'Paid',
  on_hold: 'On Hold',
};

export const PAYSLIP_STATUS_BADGE = {
  draft: 'badge-neutral',
  finalized: 'badge-info',
  paid: 'badge-success',
  on_hold: 'badge-warning',
};

export const DISTRIBUTION_STATUS_LABELS = {
  not_sent: 'Not Sent',
  sent: 'Sent',
  failed: 'Failed',
  skipped: 'Skipped',
};

export const DISTRIBUTION_STATUS_BADGE = {
  not_sent: 'badge-neutral',
  sent: 'badge-success',
  failed: 'badge-danger',
  // Not an error and not a success: nothing was tried, because there was
  // nowhere to send it.
  skipped: 'badge-warning',
};

export const LOG_STATUS_LABELS = {
  pending: 'Pending',
  sent: 'Sent',
  failed: 'Failed',
  skipped: 'Skipped',
};

export const LOG_STATUS_BADGE = {
  pending: 'badge-neutral',
  sent: 'badge-success',
  failed: 'badge-danger',
  skipped: 'badge-warning',
};

export const PAYMENT_MODE_LABELS = {
  bank_transfer: 'Bank Transfer',
  cash: 'Cash',
  cheque: 'Cheque',
  upi: 'UPI',
};

export const CHANNEL_LABELS = {
  email: 'Email',
  sms: 'SMS',
  whatsapp: 'WhatsApp',
  download: 'Download',
  portal: 'Portal',
};

export const PAY_FREQUENCY_LABELS = {
  monthly: 'Monthly',
  semi_monthly: 'Twice a month',
  weekly: 'Weekly',
};

/** Earning components, in the order a payslip reads them. */
export const EARNING_LABELS = {
  basic: 'Basic',
  hra: 'House rent allowance',
  conveyance: 'Conveyance',
  medical: 'Medical',
  specialAllowance: 'Special allowance',
  otherAllowance: 'Other allowance',
  overtime: 'Overtime',
  bonus: 'Bonus / incentive',
  arrears: 'Arrears',
  reimbursements: 'Reimbursements',
};

export const DEDUCTION_LABELS = {
  pfEmployee: 'Provident fund',
  esiEmployee: 'ESI',
  professionalTax: 'Professional tax',
  incomeTax: 'Income tax (TDS)',
  loanRecovery: 'Loan / advance recovery',
  lopDeduction: 'Loss of pay',
  otherDeduction: 'Other deduction',
};

export const EMPLOYER_LABELS = {
  pfEmployer: 'Provident fund (employer)',
  esiEmployer: 'ESI (employer)',
};

export const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

/** '2026-12' or (month, year) -> 'December 2026'. */
export function periodLabel(month, year) {
  if (typeof month === 'string' && month.includes('-')) {
    const [y, m] = month.split('-').map(Number);
    return `${MONTH_NAMES[m - 1] || m} ${y}`;
  }
  return `${MONTH_NAMES[month - 1] || month} ${year}`;
}

/**
 * A day count that may be fractional. '21' rather than '21.00', but '20.5'
 * when half a day is genuinely in play — rounding that away is the
 * difference between a correct payslip and an argument.
 */
export function formatDays(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  return Number.isInteger(n) ? String(n) : n.toFixed(1);
}

export const ROLE_LABELS = {
  super_admin: 'Super Admin',
  hr_admin: 'HR Admin',
  employee: 'Employee',
};

export const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export const DAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** '2026-12-04' -> '04 Dec 2026'. Parsed as UTC so the day never shifts. */
export function formatDateKey(key, { withYear = true, withDay = false } = {}) {
  if (!key) return '—';
  const [y, m, d] = String(key).split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  const parts = [];
  if (withDay) parts.push(`${DAY_SHORT[date.getUTCDay()]},`);
  parts.push(String(d).padStart(2, '0'));
  parts.push(date.toLocaleString('en-GB', { month: 'short', timeZone: 'UTC' }));
  if (withYear) parts.push(y);
  return parts.join(' ');
}

/** An ISO timestamp as local 'HH:mm'. */
export function formatTime(iso) {
  if (!iso) return '—';
  return new Date(iso).toLocaleTimeString('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

export function formatDateTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  return `${String(d.getDate()).padStart(2, '0')} ${d.toLocaleString('en-GB', {
    month: 'short',
  })} ${d.getFullYear()}, ${formatTime(iso)}`;
}

/** 462 -> '7h 42m'. */
export function formatMinutes(minutes) {
  const m = Math.max(0, Math.round(Number(minutes) || 0));
  if (m === 0) return '0h 00m';
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
}

/** '2 minutes ago' / 'just now'. */
export function timeAgo(iso) {
  if (!iso) return '—';
  const seconds = Math.floor((Date.now() - new Date(iso).getTime()) / 1000);
  if (seconds < 45) return 'just now';
  const units = [
    [31536000, 'year'],
    [2592000, 'month'],
    [604800, 'week'],
    [86400, 'day'],
    [3600, 'hour'],
    [60, 'minute'],
  ];
  for (const [secs, label] of units) {
    const value = Math.floor(seconds / secs);
    if (value >= 1) return `${value} ${label}${value > 1 ? 's' : ''} ago`;
  }
  return 'just now';
}

/** 1534 -> '1.5 km', 240 -> '240 m'. */
export function formatDistance(meters) {
  const m = Number(meters);
  if (!Number.isFinite(m) || m < 0) return '—';
  if (m < 1000) return `${Math.round(m)} m`;
  return `${(m / 1000).toFixed(m < 10000 ? 2 : 1)} km`;
}

/** 0.8342 -> '83%'. */
export function formatScore(score) {
  if (score == null) return '—';
  return `${Math.round(Number(score) * 100)}%`;
}

export function formatPercent(value, decimals = 1) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  return `${n.toFixed(decimals)}%`;
}

/** 'Mon, Tue, Wed' from [1,2,3]; collapses the common runs. */
export function formatWorkingDays(days = []) {
  if (!days.length) return '—';
  const sorted = [...days].sort((a, b) => a - b);
  if (sorted.join(',') === '1,2,3,4,5') return 'Mon – Fri';
  if (sorted.join(',') === '1,2,3,4,5,6') return 'Mon – Sat';
  return sorted.map((d) => DAY_SHORT[d]).join(', ');
}

export function initials(name = '') {
  return String(name)
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() || '')
    .join('');
}

/** Today's date as 'YYYY-MM-DD' in the viewer's own timezone. */
export function todayKey() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
    d.getDate()
  ).padStart(2, '0')}`;
}

/** First and last day of the month containing `date`, as date keys. */
export function monthKeyBounds(date = new Date()) {
  const y = date.getFullYear();
  const m = date.getMonth();
  const last = new Date(y, m + 1, 0).getDate();
  const mm = String(m + 1).padStart(2, '0');
  return { start: `${y}-${mm}-01`, end: `${y}-${mm}-${String(last).padStart(2, '0')}` };
}

export function monthLabel(key) {
  if (!key) return '';
  const [y, m] = key.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleString('en-GB', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
}
