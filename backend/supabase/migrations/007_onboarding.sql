-- ============================================================================
--  Onboarding — candidate verification, background checks, orientation
--
--  A candidate is deliberately NOT an employee. Onboarding runs before the
--  employee record exists: there is no login, no employeeId, no attendance.
--  `employee_id` stays null until the candidate is converted, which is the
--  single moment the two worlds meet — so a half-finished onboarding can
--  never leak into attendance, payroll or the staff directory.
--
--  Three child tables rather than three jsonb columns. Unlike the attendance
--  punches (which are embedded because the API returns them verbatim), these
--  are reviewed one row at a time by a named admin at a recorded time, and
--  each review is evidence. Rows give us per-item foreign keys to the
--  reviewing user, per-item indexes for the queue counts, and a CHECK
--  constraint per enum — none of which a jsonb blob can enforce.
-- ============================================================================

-- ─── onboarding_candidates ──────────────────────────────────────────────────
create table if not exists onboarding_candidates (
  id                  text primary key,
  name                text not null,
  email               text not null,
  mobile              text not null default '',
  department          text not null default 'General',
  designation         text not null default '',
  office_location_id  text references office_locations (id) on delete set null,
  -- Set once, when the candidate becomes staff. Null for everyone still in
  -- the pipeline, which is what every queue filters on.
  employee_id         text references employees (id) on delete set null,
  source              text not null default 'direct'
                        check (source in ('direct','referral','agency','campus','internal')),
  -- Where the candidate is in the pipeline. The controller advances this only
  -- when the preceding phase has no outstanding work.
  stage               text not null default 'documents'
                        check (stage in ('documents','background','orientation','completed')),
  status              text not null default 'pending'
                        check (status in ('pending','in_progress','verified','rejected',
                                          'on_hold','withdrawn')),
  -- Date keys, same convention as holidays: the calendar day is the fact, and
  -- the timestamptz twin exists so date arithmetic stays in SQL.
  joining_date        text check (joining_date ~ '^\d{4}-\d{2}-\d{2}$'),
  joining_date_at     timestamptz,
  orientation_date    text check (orientation_date ~ '^\d{4}-\d{2}-\d{2}$'),
  orientation_date_at timestamptz,
  invited_at          timestamptz,
  completed_at        timestamptz,
  notes               text not null default '',
  created_by          text references users (id) on delete set null,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);

-- One pipeline per person. Email is lowercased by db/supabase/rules.js on the
-- way in, so a plain unique index is enough — no need for a functional one.
create unique index if not exists onboarding_candidates_email_idx
  on onboarding_candidates (email);
create index if not exists onboarding_candidates_stage_idx
  on onboarding_candidates (stage, status);
create index if not exists onboarding_candidates_created_idx
  on onboarding_candidates (created_at desc);
create index if not exists onboarding_candidates_office_idx
  on onboarding_candidates (office_location_id);
-- Partial: the overwhelmingly common query is "who is still in the pipeline".
create index if not exists onboarding_candidates_open_idx
  on onboarding_candidates (created_at desc) where employee_id is null;

-- ─── onboarding_documents ───────────────────────────────────────────────────
create table if not exists onboarding_documents (
  id            text primary key,
  candidate_id  text not null references onboarding_candidates (id) on delete cascade,
  doc_type      text not null
                  check (doc_type in ('aadhaar','pan','passport','photo','resume',
                                      'offer_letter','education','experience',
                                      'relieving_letter','bank','address_proof',
                                      'police_verification','medical','other')),
  label         text not null default '',
  -- Storage key and the authenticated URL that serves it. Nothing is ever
  -- served from a static mount; see controllers/file.controller.js.
  file_key      text not null,
  file_url      text not null,
  mime          text not null default '',
  size_bytes    integer not null default 0 check (size_bytes >= 0),
  status        text not null default 'pending'
                  check (status in ('pending','verified','rejected','resubmit')),
  review_note   text not null default '',
  reviewed_by   text references users (id) on delete set null,
  reviewed_at   timestamptz,
  uploaded_by   text references users (id) on delete set null,
  -- Passports, police clearances and medicals go stale; a plain date key so
  -- the UI can warn before it does.
  expires_on    text check (expires_on ~ '^\d{4}-\d{2}-\d{2}$'),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
-- Deliberately NOT unique on (candidate_id, doc_type): a candidate has
-- several education certificates, and a rejected document is kept beside its
-- replacement as the record of why it was rejected.
create index if not exists onboarding_documents_candidate_idx
  on onboarding_documents (candidate_id, created_at desc);
create index if not exists onboarding_documents_status_idx
  on onboarding_documents (status);
create index if not exists onboarding_documents_type_idx
  on onboarding_documents (doc_type);

-- ─── onboarding_background_checks ───────────────────────────────────────────
create table if not exists onboarding_background_checks (
  id            text primary key,
  candidate_id  text not null references onboarding_candidates (id) on delete cascade,
  check_type    text not null
                  check (check_type in ('identity','address','employment','education',
                                        'criminal','reference','credit','medical')),
  status        text not null default 'pending'
                  check (status in ('pending','in_progress','clear','flagged',
                                    'failed','not_required')),
  vendor        text not null default '',
  reference_no  text not null default '',
  initiated_at  timestamptz,
  completed_at  timestamptz,
  findings      text not null default '',
  reviewed_by   text references users (id) on delete set null,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
-- One verdict per check type per candidate. Unlike documents, a re-run
-- replaces the verdict rather than standing beside it.
create unique index if not exists onboarding_background_candidate_type_idx
  on onboarding_background_checks (candidate_id, check_type);
create index if not exists onboarding_background_status_idx
  on onboarding_background_checks (status);

-- ─── onboarding_orientation_tasks ───────────────────────────────────────────
create table if not exists onboarding_orientation_tasks (
  id            text primary key,
  candidate_id  text not null references onboarding_candidates (id) on delete cascade,
  task          text not null
                  check (task in ('welcome_session','hr_policies','code_of_conduct',
                                  'it_setup','email_account','id_card','workplace_tour',
                                  'safety_training','team_introduction','payroll_setup',
                                  'attendance_training','probation_brief')),
  title         text not null default '',
  -- Who runs it, as free text: 'HR', 'IT', 'Reporting Manager'. Not a user
  -- reference, because the owner is usually a desk rather than a login.
  owner         text not null default '',
  status        text not null default 'pending'
                  check (status in ('pending','scheduled','completed','skipped')),
  scheduled_on  text check (scheduled_on ~ '^\d{4}-\d{2}-\d{2}$'),
  completed_at  timestamptz,
  completed_by  text references users (id) on delete set null,
  note          text not null default '',
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create unique index if not exists onboarding_orientation_candidate_task_idx
  on onboarding_orientation_tasks (candidate_id, task);
create index if not exists onboarding_orientation_status_idx
  on onboarding_orientation_tasks (status);

-- ─── updated_at maintenance ─────────────────────────────────────────────────
-- Same trigger the twelve original tables use; set_updated_at() is defined in
-- 001_schema.sql.
do $$
declare t text;
begin
  foreach t in array array[
    'onboarding_candidates','onboarding_documents',
    'onboarding_background_checks','onboarding_orientation_tasks'
  ] loop
    execute format('drop trigger if exists %I_set_updated_at on %I', t, t);
    execute format(
      'create trigger %I_set_updated_at before update on %I
         for each row execute function set_updated_at()', t, t);
  end loop;
end $$;

-- ─── Row Level Security ─────────────────────────────────────────────────────
-- Default-deny, exactly as 003_rls.sql explains. These four tables hold more
-- identity documents per row than anything else in the database — Aadhaar,
-- PAN, passport scans — so a leaked anon key must read nothing at all.
do $$
declare t text;
begin
  foreach t in array array[
    'onboarding_candidates','onboarding_documents',
    'onboarding_background_checks','onboarding_orientation_tasks'
  ] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('revoke all on table %I from anon, authenticated', t);
  end loop;
end $$;
