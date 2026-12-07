-- ============================================================================
--  Payroll — salary structures, runs, payslips, distribution
--
--  Four tables, in the order money moves through them:
--
--    salary_structures        what a person is contracted to be paid
--    payroll_runs             one month's processing, as a unit of work
--    payslips                 what one person was actually paid that month
--    payroll_distribution_logs  every attempt to deliver a payslip
--
--  Two rules shape the whole file.
--
--  1. Every total is a GENERATED column. Payroll is the one place where a
--     stored total that disagrees with its components is not a bug report,
--     it is a dispute with an employee about their salary. The application
--     writes components; Postgres derives gross, deductions and net. It is
--     not possible for code in this repository to store a net pay that does
--     not equal its own arithmetic.
--
--  2. A payslip carries its own copy of everything it was computed from —
--     the employee's name and code, the structure id, the component amounts,
--     the day counts. Renaming an employee, editing their salary structure
--     or deleting a shift must never change what a payslip from March says.
--     The same denormalisation the `attendance` table uses, for the same
--     reason, with more at stake.
-- ============================================================================

-- ─── salary_structures ──────────────────────────────────────────────────────
-- The contract, not the payment. Components are MONTHLY amounts; annual CTC
-- is derived rather than entered, so the two can never disagree.
create table if not exists salary_structures (
  id                  text primary key,
  structure_code      text not null,
  employee_id         text not null references employees (id) on delete cascade,

  -- 'active' is the one the next payroll run will use. Exactly one per
  -- employee may hold it; see salary_structures_active_employee_idx.
  status              text not null default 'draft'
                        check (status in ('draft','active','superseded','archived')),
  effective_from      text not null check (effective_from ~ '^\d{4}-\d{2}-\d{2}$'),
  effective_from_at   timestamptz,
  -- Null while the structure is open-ended. Set when it is superseded.
  effective_to        text check (effective_to ~ '^\d{4}-\d{2}-\d{2}$'),
  effective_to_at     timestamptz,
  currency            text not null default 'INR',
  pay_frequency       text not null default 'monthly'
                        check (pay_frequency in ('monthly','semi_monthly','weekly')),

  -- Earnings, monthly.
  basic               numeric(12,2) not null default 0 check (basic >= 0),
  hra                 numeric(12,2) not null default 0 check (hra >= 0),
  conveyance          numeric(12,2) not null default 0 check (conveyance >= 0),
  medical             numeric(12,2) not null default 0 check (medical >= 0),
  special_allowance   numeric(12,2) not null default 0 check (special_allowance >= 0),
  other_allowance     numeric(12,2) not null default 0 check (other_allowance >= 0),

  -- Recurring deductions taken from the employee, monthly.
  pf_employee         numeric(12,2) not null default 0 check (pf_employee >= 0),
  esi_employee        numeric(12,2) not null default 0 check (esi_employee >= 0),
  professional_tax    numeric(12,2) not null default 0 check (professional_tax >= 0),
  income_tax          numeric(12,2) not null default 0 check (income_tax >= 0),
  other_deduction     numeric(12,2) not null default 0 check (other_deduction >= 0),

  -- Employer contributions. Part of cost-to-company, never deducted from the
  -- employee — kept in their own columns precisely so no total can confuse
  -- the two.
  pf_employer         numeric(12,2) not null default 0 check (pf_employer >= 0),
  esi_employer        numeric(12,2) not null default 0 check (esi_employer >= 0),

  gross_monthly       numeric(12,2) generated always as
                        (basic + hra + conveyance + medical
                         + special_allowance + other_allowance) stored,
  deductions_monthly  numeric(12,2) generated always as
                        (pf_employee + esi_employee + professional_tax
                         + income_tax + other_deduction) stored,
  net_monthly         numeric(12,2) generated always as
                        (basic + hra + conveyance + medical
                         + special_allowance + other_allowance
                         - pf_employee - esi_employee - professional_tax
                         - income_tax - other_deduction) stored,
  ctc_monthly         numeric(12,2) generated always as
                        (basic + hra + conveyance + medical
                         + special_allowance + other_allowance
                         + pf_employer + esi_employer) stored,
  ctc_annual          numeric(14,2) generated always as
                        ((basic + hra + conveyance + medical
                          + special_allowance + other_allowance
                          + pf_employer + esi_employer) * 12) stored,

  notes               text not null default '',
  approved_by         text references users (id) on delete set null,
  approved_at         timestamptz,
  created_by          text references users (id) on delete set null,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);

create unique index if not exists salary_structures_code_idx
  on salary_structures (structure_code);
-- One live contract per person. A draft of next year's revision can sit
-- beside it, and last year's stays as 'superseded' for the payslips that
-- point at it — but two structures can never both be the one in force.
create unique index if not exists salary_structures_active_employee_idx
  on salary_structures (employee_id) where status = 'active';
create index if not exists salary_structures_employee_idx
  on salary_structures (employee_id, effective_from desc);
create index if not exists salary_structures_status_idx
  on salary_structures (status);

-- ─── payroll_runs ───────────────────────────────────────────────────────────
create table if not exists payroll_runs (
  id              text primary key,
  run_code        text not null,
  period_month    integer not null check (period_month between 1 and 12),
  period_year     integer not null check (period_year between 2000 and 2100),
  -- Derived, so '2026-3' can never be written where '2026-03' was meant.
  period_key      text generated always as
                    (period_year::text || '-' || lpad(period_month::text, 2, '0')) stored,
  label           text not null default '',

  -- draft      created, nothing generated yet
  -- processing payslips generated, still being adjusted
  -- review     figures frozen for checking
  -- approved   signed off, ready to pay
  -- paid       money has left; terminal
  -- cancelled  abandoned; terminal, and excluded from the one-run-per-month rule
  status          text not null default 'draft'
                    check (status in ('draft','processing','review',
                                      'approved','paid','cancelled')),
  pay_date        text check (pay_date ~ '^\d{4}-\d{2}-\d{2}$'),
  pay_date_at     timestamptz,
  payment_mode    text not null default 'bank_transfer'
                    check (payment_mode in ('bank_transfer','cash','cheque','upi')),
  currency        text not null default 'INR',

  -- A cache of the payslip aggregate, never a second source of truth: the
  -- controller recomputes all four from the payslips after every change that
  -- could move them. They exist because painting a list of runs otherwise
  -- means reading every payslip of every run on the page.
  employee_count    integer not null default 0 check (employee_count >= 0),
  total_gross       numeric(14,2) not null default 0,
  total_deductions  numeric(14,2) not null default 0,
  total_net         numeric(14,2) not null default 0,

  notes           text not null default '',
  generated_at    timestamptz,
  generated_by    text references users (id) on delete set null,
  approved_by     text references users (id) on delete set null,
  approved_at     timestamptz,
  paid_by         text references users (id) on delete set null,
  paid_at         timestamptz,
  cancel_reason   text not null default '',
  created_by      text references users (id) on delete set null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

create unique index if not exists payroll_runs_code_idx on payroll_runs (run_code);
-- One live run per month. A cancelled run does not block a replacement, which
-- is the whole point of being able to cancel one.
create unique index if not exists payroll_runs_open_period_idx
  on payroll_runs (period_year, period_month) where status <> 'cancelled';
create index if not exists payroll_runs_status_idx on payroll_runs (status, period_key desc);

-- ─── payslips ───────────────────────────────────────────────────────────────
create table if not exists payslips (
  id                  text primary key,
  payslip_no          text not null,
  payroll_run_id      text not null references payroll_runs (id) on delete cascade,
  employee_id         text not null references employees (id) on delete cascade,
  -- Nullable and `set null`: deleting a draft structure must not take the
  -- payslip that was computed from it with it. The amounts below are the
  -- record; this is only a pointer back to where they came from.
  salary_structure_id text references salary_structures (id) on delete set null,

  -- Identity as it stood on pay day.
  employee_code       text not null default '',
  employee_name       text not null default '',
  department          text not null default '',
  designation         text not null default '',
  period_month        integer not null check (period_month between 1 and 12),
  period_year         integer not null check (period_year between 2000 and 2100),
  period_key          text generated always as
                        (period_year::text || '-' || lpad(period_month::text, 2, '0')) stored,

  -- Attendance, in days. Half-days make these fractional, hence numeric.
  working_days        numeric(5,2) not null default 0 check (working_days >= 0),
  paid_days           numeric(5,2) not null default 0 check (paid_days >= 0),
  lop_days            numeric(5,2) not null default 0 check (lop_days >= 0),
  -- Working days with no attendance record at all. Deliberately NOT counted
  -- as loss of pay: a gap in attendance data is a question for an admin, not
  -- a silent deduction from someone's salary. Carried so the UI can ask it.
  unmarked_days       numeric(5,2) not null default 0 check (unmarked_days >= 0),

  -- Earnings. The first six are the structure's monthly components, paid in
  -- full; loss of pay is taken below as its own deduction line rather than by
  -- quietly shrinking these, so a payslip can be read as "earned X, lost Y".
  basic               numeric(12,2) not null default 0 check (basic >= 0),
  hra                 numeric(12,2) not null default 0 check (hra >= 0),
  conveyance          numeric(12,2) not null default 0 check (conveyance >= 0),
  medical             numeric(12,2) not null default 0 check (medical >= 0),
  special_allowance   numeric(12,2) not null default 0 check (special_allowance >= 0),
  other_allowance     numeric(12,2) not null default 0 check (other_allowance >= 0),
  overtime            numeric(12,2) not null default 0 check (overtime >= 0),
  bonus               numeric(12,2) not null default 0 check (bonus >= 0),
  arrears             numeric(12,2) not null default 0 check (arrears >= 0),
  reimbursements      numeric(12,2) not null default 0 check (reimbursements >= 0),

  -- Deductions.
  pf_employee         numeric(12,2) not null default 0 check (pf_employee >= 0),
  esi_employee        numeric(12,2) not null default 0 check (esi_employee >= 0),
  professional_tax    numeric(12,2) not null default 0 check (professional_tax >= 0),
  income_tax          numeric(12,2) not null default 0 check (income_tax >= 0),
  loan_recovery       numeric(12,2) not null default 0 check (loan_recovery >= 0),
  lop_deduction       numeric(12,2) not null default 0 check (lop_deduction >= 0),
  other_deduction     numeric(12,2) not null default 0 check (other_deduction >= 0),

  -- Employer side, carried for cost reporting. Not part of net pay.
  pf_employer         numeric(12,2) not null default 0 check (pf_employer >= 0),
  esi_employer        numeric(12,2) not null default 0 check (esi_employer >= 0),

  gross_earnings      numeric(12,2) generated always as
                        (basic + hra + conveyance + medical + special_allowance
                         + other_allowance + overtime + bonus + arrears
                         + reimbursements) stored,
  total_deductions    numeric(12,2) generated always as
                        (pf_employee + esi_employee + professional_tax + income_tax
                         + loan_recovery + lop_deduction + other_deduction) stored,
  -- May legitimately be negative while a run is being built — a month that is
  -- almost entirely loss of pay really can owe the company money. The
  -- controller refuses to FINALISE such a payslip, which is where the
  -- judgement belongs; the column records arithmetic, not policy.
  net_pay             numeric(12,2) generated always as
                        (basic + hra + conveyance + medical + special_allowance
                         + other_allowance + overtime + bonus + arrears
                         + reimbursements
                         - pf_employee - esi_employee - professional_tax
                         - income_tax - loan_recovery - lop_deduction
                         - other_deduction) stored,
  ctc_total           numeric(12,2) generated always as
                        (basic + hra + conveyance + medical + special_allowance
                         + other_allowance + overtime + bonus + arrears
                         + reimbursements + pf_employer + esi_employer) stored,

  status              text not null default 'draft'
                        check (status in ('draft','finalized','paid','on_hold')),
  -- Set by any hand edit. Re-generating a run recomputes untouched drafts but
  -- leaves these alone unless explicitly told otherwise: an admin who
  -- corrected a figure should not lose it to the next click of Generate.
  is_adjusted         boolean not null default false,
  payment_mode        text not null default 'bank_transfer'
                        check (payment_mode in ('bank_transfer','cash','cheque','upi')),
  payment_reference   text not null default '',
  paid_on             text check (paid_on ~ '^\d{4}-\d{2}-\d{2}$'),
  paid_on_at          timestamptz,
  -- Last delivery outcome, so the payslips list can show it without joining
  -- the whole log. The log remains the history; this is the latest page of it.
  distribution_status text not null default 'not_sent'
                        check (distribution_status in ('not_sent','sent','failed','skipped')),
  distributed_at      timestamptz,
  remarks             text not null default '',
  finalized_by        text references users (id) on delete set null,
  finalized_at        timestamptz,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);

create unique index if not exists payslips_no_idx on payslips (payslip_no);
-- One payslip per person per run. Re-generating a run must update these rows,
-- not add a second slip for the same month.
create unique index if not exists payslips_run_employee_idx
  on payslips (payroll_run_id, employee_id);
create index if not exists payslips_employee_period_idx
  on payslips (employee_id, period_key desc);
create index if not exists payslips_status_idx on payslips (status);
create index if not exists payslips_distribution_idx on payslips (distribution_status);

-- ─── payroll_distribution_logs ──────────────────────────────────────────────
-- Append-mostly. A failed send is as important as a successful one: "we sent
-- it" and "we tried and the mailbox bounced" are different answers to an
-- employee asking where their payslip is.
create table if not exists payroll_distribution_logs (
  id              text primary key,
  payroll_run_id  text not null references payroll_runs (id) on delete cascade,
  payslip_id      text not null references payslips (id) on delete cascade,
  employee_id     text not null references employees (id) on delete cascade,
  employee_code   text not null default '',
  employee_name   text not null default '',
  channel         text not null default 'email'
                    check (channel in ('email','sms','whatsapp','download','portal')),
  status          text not null default 'pending'
                    check (status in ('pending','sent','failed','skipped')),
  -- The address actually used, kept verbatim: "sent to the wrong address" is
  -- only answerable if the address is on the row.
  recipient       text not null default '',
  subject         text not null default '',
  provider        text not null default '',
  attempts        integer not null default 1 check (attempts >= 0),
  error           text not null default '',
  sent_at         timestamptz,
  requested_by    text references users (id) on delete set null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

create index if not exists distribution_logs_run_idx
  on payroll_distribution_logs (payroll_run_id, created_at desc);
create index if not exists distribution_logs_payslip_idx
  on payroll_distribution_logs (payslip_id, created_at desc);
create index if not exists distribution_logs_status_idx
  on payroll_distribution_logs (status, created_at desc);

-- ─── updated_at maintenance ─────────────────────────────────────────────────
-- set_updated_at() is defined in 001_schema.sql.
do $$
declare t text;
begin
  foreach t in array array[
    'salary_structures','payroll_runs','payslips','payroll_distribution_logs'
  ] loop
    execute format('drop trigger if exists %I_set_updated_at on %I', t, t);
    execute format(
      'create trigger %I_set_updated_at before update on %I
         for each row execute function set_updated_at()', t, t);
  end loop;
end $$;

-- ─── Row Level Security ─────────────────────────────────────────────────────
-- Default-deny, as 003_rls.sql explains. These four tables hold every salary
-- in the company. If one key leaks, it must be able to read nothing at all.
do $$
declare t text;
begin
  foreach t in array array[
    'salary_structures','payroll_runs','payslips','payroll_distribution_logs'
  ] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('revoke all on table %I from anon, authenticated', t);
  end loop;
end $$;
