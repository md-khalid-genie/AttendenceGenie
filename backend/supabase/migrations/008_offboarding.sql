-- ============================================================================
--  Offboarding — exit requests, no-dues clearance, letters, full & final
--
--  The mirror image of 007_onboarding.sql. Onboarding runs *before* an
--  employee exists; offboarding runs while they still do, and ends by taking
--  their access away. So unlike a candidate, every row here points at a real
--  `employees` row from the moment it is created.
--
--  Four child concerns, four tables, for the same reason onboarding uses
--  child tables rather than jsonb: each clearance, each letter and each
--  settlement line is signed off by a named person at a recorded time and is
--  evidence afterwards. A departing employee who disputes a deduction, or an
--  auditor asking who cleared IT assets, needs a row with a foreign key to
--  the user who did it — not a key inside a blob.
-- ============================================================================

-- ─── exit_requests ──────────────────────────────────────────────────────────
create table if not exists exit_requests (
  id                   text primary key,
  -- Human-readable handle. The admin UI searches by it, and it is what gets
  -- quoted in email and on the relieving letter, so it is not the row id.
  exit_code            text not null,
  -- Not nullable, and not `set null` on delete: an exit record with no
  -- employee is meaningless, and deleting the employee should take the exit
  -- file with it rather than leave an orphan naming a person who is gone.
  employee_id          text not null references employees (id) on delete cascade,
  exit_type            text not null default 'resignation'
                         check (exit_type in ('resignation','termination','retirement',
                                              'end_of_contract','absconding','layoff')),
  reason               text not null default '',
  -- The decision on the request itself. 'completed' is set only by the final
  -- irreversible step, which also deactivates the employee.
  status               text not null default 'pending'
                         check (status in ('pending','approved','rejected',
                                           'withdrawn','completed')),
  -- Where the exit has reached. The controller advances this only when the
  -- preceding phase has nothing outstanding.
  stage                text not null default 'request'
                         check (stage in ('request','clearance','documents',
                                          'settlement','completed')),
  -- Date keys with their UTC-midnight twins, same convention as holidays and
  -- onboarding: the calendar day is the fact, the timestamp lets SQL compare.
  resignation_date     text check (resignation_date ~ '^\d{4}-\d{2}-\d{2}$'),
  resignation_date_at  timestamptz,
  last_working_date    text check (last_working_date ~ '^\d{4}-\d{2}-\d{2}$'),
  last_working_date_at timestamptz,
  notice_period_days   integer not null default 0 check (notice_period_days >= 0),
  -- Waiving notice is a decision with money attached: it is what stops the
  -- settlement from recovering unserved notice. Recorded, not implied.
  notice_waived        boolean not null default false,
  -- Null until somebody decides. Deliberately three-valued: "not yet judged"
  -- is not the same answer as "no".
  rehire_eligible      boolean,
  exit_interview_done  boolean not null default false,
  exit_interview_notes text not null default '',
  decided_by           text references users (id) on delete set null,
  decided_at           timestamptz,
  decision_note        text not null default '',
  completed_at         timestamptz,
  notes                text not null default '',
  created_by           text references users (id) on delete set null,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now()
);

create unique index if not exists exit_requests_code_idx on exit_requests (exit_code);

-- One live exit per employee. Partial, so a rejected or withdrawn request
-- does not block the person from resigning again later — which happens, and
-- a plain unique index would wrongly forbid it.
create unique index if not exists exit_requests_open_employee_idx
  on exit_requests (employee_id)
  where status not in ('rejected','withdrawn');

create index if not exists exit_requests_stage_idx on exit_requests (stage, status);
create index if not exists exit_requests_created_idx on exit_requests (created_at desc);
create index if not exists exit_requests_lwd_idx on exit_requests (last_working_date);
-- The overwhelmingly common query is "whose exit is still running".
create index if not exists exit_requests_active_idx
  on exit_requests (created_at desc)
  where status in ('pending','approved');

-- ─── exit_clearances ────────────────────────────────────────────────────────
-- The "No Dues Clearance" tab: one row per department that has to sign off.
create table if not exists exit_clearances (
  id              text primary key,
  exit_request_id text not null references exit_requests (id) on delete cascade,
  department      text not null
                    check (department in ('it','finance','hr','admin',
                                          'reporting_manager','projects','security')),
  status          text not null default 'pending'
                    check (status in ('pending','in_progress','cleared',
                                      'blocked','not_applicable')),
  -- Money the employee still owes this department. It is not decoration: the
  -- settlement pulls the sum of these into its recovery lines, so a figure
  -- entered here is a figure deducted later.
  dues_amount     numeric(12,2) not null default 0 check (dues_amount >= 0),
  assets_pending  text not null default '',
  remarks         text not null default '',
  cleared_by      text references users (id) on delete set null,
  cleared_at      timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

-- A department signs off once per exit. Unlike an onboarding document (where
-- a rejected upload must stay beside its replacement), a clearance is a
-- current position, not an artifact — it moves between states in place.
create unique index if not exists exit_clearances_request_dept_idx
  on exit_clearances (exit_request_id, department);
create index if not exists exit_clearances_status_idx on exit_clearances (status);

-- ─── exit_documents ─────────────────────────────────────────────────────────
-- Relieving letters, experience letters and the rest of the paper an exit
-- produces. These are instruments the company ISSUES, which is why there is
-- one current row per type — as opposed to onboarding_documents, which are
-- artifacts the candidate UPLOADS and where every attempt is kept.
create table if not exists exit_documents (
  id              text primary key,
  exit_request_id text not null references exit_requests (id) on delete cascade,
  doc_type        text not null
                    check (doc_type in ('relieving_letter','experience_letter',
                                        'service_certificate','noc',
                                        'settlement_statement','resignation_letter',
                                        'handover_note','other')),
  status          text not null default 'pending'
                    check (status in ('pending','issued','revoked','not_applicable')),
  reference_no    text not null default '',
  issued_on       text check (issued_on ~ '^\d{4}-\d{2}-\d{2}$'),
  issued_on_at    timestamptz,
  issued_by       text references users (id) on delete set null,
  -- Null until a file is actually attached: a letter can be marked issued on
  -- paper before anything is uploaded, and pretending otherwise would force
  -- an empty string into a column that means "where the PDF lives".
  file_key        text,
  file_url        text,
  mime            text not null default '',
  size_bytes      integer not null default 0 check (size_bytes >= 0),
  uploaded_by     text references users (id) on delete set null,
  revoked_at      timestamptz,
  revoke_reason   text not null default '',
  notes           text not null default '',
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

create unique index if not exists exit_documents_request_type_idx
  on exit_documents (exit_request_id, doc_type);
create index if not exists exit_documents_status_idx on exit_documents (doc_type, status);

-- ─── exit_settlements ───────────────────────────────────────────────────────
-- The "Full & Final Settlement" tab. Exactly one per exit.
create table if not exists exit_settlements (
  id                text primary key,
  exit_request_id   text not null references exit_requests (id) on delete cascade,
  status            text not null default 'pending'
                      check (status in ('pending','computed','approved','paid','on_hold')),
  currency          text not null default 'INR',

  -- Earnings
  pending_salary    numeric(12,2) not null default 0 check (pending_salary    >= 0),
  leave_encashment  numeric(12,2) not null default 0 check (leave_encashment  >= 0),
  bonus             numeric(12,2) not null default 0 check (bonus             >= 0),
  gratuity          numeric(12,2) not null default 0 check (gratuity          >= 0),
  other_earnings    numeric(12,2) not null default 0 check (other_earnings    >= 0),

  -- Deductions
  notice_recovery   numeric(12,2) not null default 0 check (notice_recovery   >= 0),
  asset_recovery    numeric(12,2) not null default 0 check (asset_recovery    >= 0),
  advance_recovery  numeric(12,2) not null default 0 check (advance_recovery  >= 0),
  other_deductions  numeric(12,2) not null default 0 check (other_deductions  >= 0),

  -- Generated, not stored by the application. Money that is summed in a
  -- controller can drift from its components the moment one component is
  -- edited and the total is not; here it cannot, because there is no code
  -- path that writes these at all. They are read-only to PostgREST too.
  gross_amount      numeric(12,2) generated always as
                      (pending_salary + leave_encashment + bonus + gratuity
                       + other_earnings) stored,
  total_deductions  numeric(12,2) generated always as
                      (notice_recovery + asset_recovery + advance_recovery
                       + other_deductions) stored,
  net_amount        numeric(12,2) generated always as
                      (pending_salary + leave_encashment + bonus + gratuity
                       + other_earnings
                       - notice_recovery - asset_recovery - advance_recovery
                       - other_deductions) stored,

  payable_on        text check (payable_on ~ '^\d{4}-\d{2}-\d{2}$'),
  payable_on_at     timestamptz,
  paid_on           text check (paid_on ~ '^\d{4}-\d{2}-\d{2}$'),
  paid_on_at        timestamptz,
  payment_reference text not null default '',
  computed_by       text references users (id) on delete set null,
  computed_at       timestamptz,
  approved_by       text references users (id) on delete set null,
  approved_at       timestamptz,
  remarks           text not null default '',
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);

create unique index if not exists exit_settlements_request_idx
  on exit_settlements (exit_request_id);
create index if not exists exit_settlements_status_idx on exit_settlements (status);

-- ─── updated_at maintenance ─────────────────────────────────────────────────
-- set_updated_at() is defined in 001_schema.sql.
do $$
declare t text;
begin
  foreach t in array array[
    'exit_requests','exit_clearances','exit_documents','exit_settlements'
  ] loop
    execute format('drop trigger if exists %I_set_updated_at on %I', t, t);
    execute format(
      'create trigger %I_set_updated_at before update on %I
         for each row execute function set_updated_at()', t, t);
  end loop;
end $$;

-- ─── Row Level Security ─────────────────────────────────────────────────────
-- Default-deny, as 003_rls.sql explains. These tables carry salary figures,
-- recovery amounts and the stated reason a person left — among the most
-- sensitive rows in the database — so a leaked anon key must read nothing.
do $$
declare t text;
begin
  foreach t in array array[
    'exit_requests','exit_clearances','exit_documents','exit_settlements'
  ] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('revoke all on table %I from anon, authenticated', t);
  end loop;
end $$;
