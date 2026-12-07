-- ============================================================================
--  Genie Attendance — MongoDB to PostgreSQL schema
--
--  Design decisions, and why:
--
--  1. PRIMARY KEYS are text holding a 24-character ObjectId hex string, not
--     uuid. The application already hands these ids out everywhere: inside
--     signed QR tokens (`sub`), in JWT subjects, in every API response. A
--     uuid would change all of those and break printed QR codes. Ids are
--     generated application-side exactly as Mongoose does today.
--
--  2. EMBEDDED DOCUMENTS stay embedded, as jsonb. `clock_in` / `clock_out`
--     each carry nested location, background and device objects that the API
--     returns verbatim. Normalising them would be more idiomatic Postgres but
--     would change every response shape, which the brief forbids.
--
--  3. COLUMNS are snake_case. The repository layer maps to the camelCase the
--     application expects; quoting camelCase identifiers throughout SQL is a
--     persistent source of error.
--
--  4. CHECK constraints reproduce the Mongoose enums and range validators so
--     the database refuses bad data even if a code path forgets to.
-- ============================================================================

-- ─── Enumerated values (as CHECK constraints, to keep migrations simple) ────

-- ─── office_locations ───────────────────────────────────────────────────────
create table if not exists office_locations (
  id                      text primary key,
  name                    text not null,
  address                 text not null default '',
  latitude                double precision not null check (latitude between -90 and 90),
  longitude               double precision not null check (longitude between -180 and 180),
  geofence_radius_meters  integer not null default 150
                            check (geofence_radius_meters between 10 and 20000),
  timezone                text not null default 'Asia/Kolkata',
  is_active               boolean not null default true,
  created_by              text,
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now()
);
create index if not exists office_locations_is_active_idx on office_locations (is_active);

-- ─── shifts ─────────────────────────────────────────────────────────────────
create table if not exists shifts (
  id             text primary key,
  name           text not null,
  start_time     text not null check (start_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  end_time       text not null check (end_time   ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  grace_minutes  integer not null default 15 check (grace_minutes between 0 and 240),
  -- Mongo stored this as an array of 0-6; int[] keeps that shape exactly.
  working_days   integer[] not null default '{1,2,3,4,5}',
  is_default     boolean not null default false,
  is_active      boolean not null default true,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
create index if not exists shifts_is_active_idx on shifts (is_active);
-- Replaces the pre-save hook that demoted other defaults: the database now
-- guarantees at most one default shift, rather than trusting application code.
create unique index if not exists shifts_one_default_idx
  on shifts ((is_default)) where is_default;

-- ─── users ──────────────────────────────────────────────────────────────────
create table if not exists users (
  id                 text primary key,
  name               text not null,
  email              text not null unique,
  -- bcrypt hash. Never selected by default in the repository layer, mirroring
  -- Mongoose's `select: false`.
  password           text not null,
  role               text not null default 'employee'
                       check (role in ('super_admin', 'hr_admin', 'employee')),
  employee_id_ref    text,
  is_active          boolean not null default true,
  last_login_at      timestamptz,
  -- Any JWT issued before this instant is rejected.
  tokens_valid_from  timestamptz not null default now(),
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);
create index if not exists users_role_idx      on users (role);
create index if not exists users_is_active_idx on users (is_active);

-- ─── employees ──────────────────────────────────────────────────────────────
create table if not exists employees (
  id                 text primary key,
  employee_id        text not null unique,
  name               text not null,
  mobile             text not null unique check (mobile ~ '^[0-9]{10,15}$'),
  email              text not null default '',
  department         text not null default 'General',
  designation        text not null default '',
  profile_photo      text not null default '',
  office_location_id text not null references office_locations (id),
  shift_id           text references shifts (id),
  joining_date       timestamptz not null default now(),
  is_active          boolean not null default true,
  user_id            text references users (id),
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);
create index if not exists employees_department_idx   on employees (department);
create index if not exists employees_office_idx       on employees (office_location_id);
create index if not exists employees_is_active_idx    on employees (is_active);
-- Replaces Mongo's text index on name/employeeId/department.
create index if not exists employees_search_idx on employees
  using gin (to_tsvector('simple', name || ' ' || employee_id || ' ' || department));

alter table users
  drop constraint if exists users_employee_fk,
  add constraint users_employee_fk
    foreign key (employee_id_ref) references employees (id) on delete set null;

alter table office_locations
  drop constraint if exists office_locations_created_by_fk,
  add constraint office_locations_created_by_fk
    foreign key (created_by) references users (id) on delete set null;

-- ─── qr_codes ───────────────────────────────────────────────────────────────
create table if not exists qr_codes (
  id                      text primary key,
  code                    text not null unique,
  token                   text not null,
  session_label           text not null default 'General Session',
  purpose                 text not null default 'both'
                            check (purpose in ('clock_in', 'clock_out', 'both')),
  office_location_id      text not null references office_locations (id),
  is_permanent            boolean not null default false,
  -- Null for a permanent code.
  validity_minutes        integer check (validity_minutes between 1 and 1440),
  -- Null means it never expires.
  expires_at              timestamptz,
  is_active               boolean not null default true,
  single_use_per_employee boolean not null default true,
  max_scans               integer not null default 0 check (max_scans >= 0),
  scan_count              integer not null default 0 check (scan_count >= 0),
  -- Array of { employee, attendance, action, at, ip }.
  usages                  jsonb not null default '[]'::jsonb,
  created_by              text not null references users (id),
  revoked_at              timestamptz,
  revoked_by              text references users (id),
  replaces                text references qr_codes (id),
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now()
);
create index if not exists qr_codes_purpose_idx  on qr_codes (purpose);
create index if not exists qr_codes_office_idx   on qr_codes (office_location_id);
create index if not exists qr_codes_expires_idx  on qr_codes (expires_at);
create index if not exists qr_codes_active_idx   on qr_codes (is_active, expires_at desc);
-- At most one live permanent code per office. This is the direct equivalent of
-- the Mongo partial unique index, and it is the database — not application
-- logic — that makes two admins opening the screen at once safe.
create unique index if not exists qr_codes_one_permanent_per_office_idx
  on qr_codes (office_location_id)
  where is_permanent and revoked_at is null;

-- ─── otp_verifications ──────────────────────────────────────────────────────
create table if not exists otp_verifications (
  id           text primary key,
  mobile       text not null,
  employee_id  text not null references employees (id) on delete cascade,
  otp_hash     text not null,
  purpose      text not null default 'attendance'
                 check (purpose in ('attendance', 'login')),
  qr_code_id   text references qr_codes (id) on delete set null,
  expires_at   timestamptz not null,
  attempts     integer not null default 0,
  verified     boolean not null default false,
  verified_at  timestamptz,
  -- The replay guard: a session may be exchanged for attendance exactly once.
  consumed_at  timestamptz,
  request_ip   text not null default '',
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create index if not exists otp_mobile_idx   on otp_verifications (mobile, created_at desc);
create index if not exists otp_purpose_idx  on otp_verifications (purpose);
create index if not exists otp_expires_idx  on otp_verifications (expires_at);

-- ─── background_references ──────────────────────────────────────────────────
create table if not exists background_references (
  id                 text primary key,
  name               text not null,
  description        text not null default '',
  office_location_id text not null references office_locations (id),
  image_url          text not null,
  storage_key        text not null,
  -- { phash, histogram[], blockMean[], width, height }
  fingerprint        jsonb not null,
  threshold          double precision check (threshold between 0 and 1),
  is_active          boolean not null default true,
  uploaded_by        text not null references users (id),
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);
create index if not exists background_refs_office_idx on background_references (office_location_id);
create index if not exists background_refs_active_idx on background_references (is_active);

-- ─── attendance ─────────────────────────────────────────────────────────────
create table if not exists attendance (
  id                   text primary key,
  employee_id          text not null references employees (id) on delete cascade,
  -- Denormalised at write time so history stays accurate if the employee
  -- record is later edited. Mirrors the Mongo document exactly.
  employee_code        text not null,
  employee_name        text not null,
  mobile               text not null default '',
  department           text not null default '',
  office_location_id   text not null references office_locations (id),
  shift_id             text references shifts (id),
  -- Calendar day key in the office timezone, 'YYYY-MM-DD'.
  date                 text not null check (date ~ '^\d{4}-\d{2}-\d{2}$'),
  date_at              timestamptz not null,
  -- Embedded punches, each with nested location / background / device.
  clock_in             jsonb,
  clock_out            jsonb,
  status               text not null default 'present'
                         check (status in ('present','late','half_day','absent','on_leave')),
  verification_status  text not null default 'verified'
                         check (verification_status in ('verified','pending_review','failed','rejected')),
  working_minutes      integer not null default 0 check (working_minutes >= 0),
  late_by_minutes      integer not null default 0 check (late_by_minutes >= 0),
  reviewed_by          text references users (id),
  reviewed_at          timestamptz,
  review_note          text not null default '',
  is_test_record       boolean not null default false,
  is_manual            boolean not null default false,
  created_by_admin     text references users (id),
  notes                text not null default '',
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now()
);
-- The single most important constraint in the system: one attendance row per
-- employee per day. Concurrent submissions collide here rather than producing
-- two records.
create unique index if not exists attendance_employee_date_idx
  on attendance (employee_id, date);
create index if not exists attendance_date_status_idx    on attendance (date_at desc, status);
create index if not exists attendance_verification_idx   on attendance (verification_status, date_at desc);
create index if not exists attendance_office_idx         on attendance (office_location_id, date_at desc);
create index if not exists attendance_employee_code_idx  on attendance (employee_code);
create index if not exists attendance_test_idx           on attendance (is_test_record);

-- ─── leave_requests ─────────────────────────────────────────────────────────
create table if not exists leave_requests (
  id             text primary key,
  employee_id    text not null references employees (id) on delete cascade,
  employee_code  text not null,
  employee_name  text not null,
  type           text not null
                   check (type in ('casual','sick','earned','unpaid','comp_off','maternity')),
  from_date      timestamptz not null,
  to_date        timestamptz not null,
  days           numeric(5,1) not null check (days >= 0.5),
  reason         text not null,
  status         text not null default 'pending'
                   check (status in ('pending','approved','rejected','cancelled')),
  reviewed_by    text references users (id),
  reviewed_at    timestamptz,
  review_note    text not null default '',
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  -- Replaces the pre-validate hook.
  constraint leave_range_valid check (to_date >= from_date)
);
create index if not exists leave_employee_idx on leave_requests (employee_id, from_date desc);
create index if not exists leave_status_idx   on leave_requests (status);

-- ─── attendance_corrections ─────────────────────────────────────────────────
create table if not exists attendance_corrections (
  id                  text primary key,
  employee_id         text not null references employees (id) on delete cascade,
  employee_code       text not null,
  employee_name       text not null,
  attendance_id       text references attendance (id) on delete set null,
  date                text not null check (date ~ '^\d{4}-\d{2}-\d{2}$'),
  requested_clock_in  timestamptz,
  requested_clock_out timestamptz,
  reason              text not null,
  status              text not null default 'pending'
                        check (status in ('pending','approved','rejected')),
  reviewed_by         text references users (id),
  reviewed_at         timestamptz,
  review_note         text not null default '',
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  -- Replaces the pre-validate hook requiring at least one punch.
  constraint correction_has_a_punch
    check (requested_clock_in is not null or requested_clock_out is not null)
);
create index if not exists corrections_employee_idx on attendance_corrections (employee_id, date);
create index if not exists corrections_status_idx   on attendance_corrections (status);

-- ─── holidays ───────────────────────────────────────────────────────────────
create table if not exists holidays (
  id                 text primary key,
  name               text not null,
  date               text not null check (date ~ '^\d{4}-\d{2}-\d{2}$'),
  date_at            timestamptz not null,
  type               text not null default 'public'
                       check (type in ('public','optional','company')),
  description        text not null default '',
  office_location_id text references office_locations (id) on delete cascade,
  created_by         text references users (id),
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);
-- Mongo's unique index treated null officeLocation as a distinct value, which
-- Postgres does NOT by default — nulls are never equal. `nulls not distinct`
-- restores the original behaviour so two company-wide holidays on one date
-- still collide.
create unique index if not exists holidays_date_office_idx
  on holidays (date, office_location_id) nulls not distinct;

-- ─── audit_logs ─────────────────────────────────────────────────────────────
create table if not exists audit_logs (
  id          text primary key,
  actor       text references users (id) on delete set null,
  actor_name  text not null default 'system',
  actor_role  text not null default 'system',
  action      text not null,
  entity      text not null default '',
  entity_id   text not null default '',
  outcome     text not null default 'success' check (outcome in ('success','failure')),
  message     text not null default '',
  meta        jsonb not null default '{}'::jsonb,
  ip          text not null default '',
  user_agent  text not null default '',
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index if not exists audit_created_idx on audit_logs (created_at desc);
create index if not exists audit_action_idx  on audit_logs (action, created_at desc);
create index if not exists audit_entity_idx  on audit_logs (entity);
create index if not exists audit_outcome_idx on audit_logs (outcome);

-- ─── updated_at maintenance ─────────────────────────────────────────────────
-- Mongoose's { timestamps: true } kept updatedAt current on every save. A
-- trigger reproduces that without every query having to remember.
create or replace function set_updated_at() returns trigger
language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

do $$
declare t text;
begin
  foreach t in array array[
    'office_locations','shifts','users','employees','qr_codes',
    'otp_verifications','background_references','attendance',
    'leave_requests','attendance_corrections','holidays','audit_logs'
  ] loop
    execute format('drop trigger if exists %I_set_updated_at on %I', t, t);
    execute format(
      'create trigger %I_set_updated_at before update on %I
         for each row execute function set_updated_at()', t, t);
  end loop;
end $$;
