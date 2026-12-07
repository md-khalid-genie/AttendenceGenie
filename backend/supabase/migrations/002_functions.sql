-- ============================================================================
--  Atomic operations
--
--  These exist because PostgREST cannot express "change this row only if the
--  column is still null" as one statement. Done as read-then-write from the
--  application, each of these reopens a race the system was built to close:
--  double clock-ins, and replayed verification sessions. Every one of them is
--  covered by the end-to-end suite.
-- ============================================================================

-- ─── Replay guard ───────────────────────────────────────────────────────────
-- Mongo: findOneAndUpdate({ _id, verified: true, consumedAt: null },
--                         { $set: { consumedAt: now } })
-- Returns true for exactly one caller; every later attempt gets false.
create or replace function consume_otp_session(p_id text)
returns boolean
language plpgsql as $$
declare
  claimed integer;
begin
  update otp_verifications
     set consumed_at = now()
   where id = p_id
     and verified
     and consumed_at is null;
  get diagnostics claimed = row_count;
  return claimed = 1;
end;
$$;

-- Releases a consumed session when the attendance write that followed it
-- failed, so the employee can retry without a fresh SMS.
create or replace function release_otp_session(p_id text)
returns void
language sql as $$
  update otp_verifications set consumed_at = null where id = p_id;
$$;

-- ─── Clock in ───────────────────────────────────────────────────────────────
-- Mongo: findOneAndUpdate({ employee, date, clockIn: null },
--                         { $setOnInsert: {...}, $set: {...} }, { upsert: true })
--
-- Insert the day if it does not exist; fill in the clock-in if the day exists
-- but has none. A day that already has a clock-in matches neither branch and
-- returns no row — which is how the caller detects a duplicate punch, exactly
-- as the Mongo unique-index collision did.
create or replace function attendance_clock_in(p jsonb)
returns setof attendance
language plpgsql as $$
begin
  return query
  insert into attendance (
    id, employee_id, employee_code, employee_name, mobile, department,
    office_location_id, shift_id, date, date_at,
    clock_in, status, verification_status, late_by_minutes, is_test_record, notes
  ) values (
    p->>'id',
    p->>'employee_id',
    p->>'employee_code',
    p->>'employee_name',
    coalesce(p->>'mobile', ''),
    coalesce(p->>'department', ''),
    p->>'office_location_id',
    nullif(p->>'shift_id', ''),
    p->>'date',
    (p->>'date_at')::timestamptz,
    p->'clock_in',
    p->>'status',
    p->>'verification_status',
    coalesce((p->>'late_by_minutes')::integer, 0),
    coalesce((p->>'is_test_record')::boolean, false),
    coalesce(p->>'notes', '')
  )
  on conflict (employee_id, date) do update set
    clock_in            = excluded.clock_in,
    status              = excluded.status,
    verification_status = excluded.verification_status,
    late_by_minutes     = excluded.late_by_minutes,
    is_test_record      = excluded.is_test_record,
    notes               = excluded.notes
  where attendance.clock_in is null
  returning *;
end;
$$;

-- ─── Clock out ──────────────────────────────────────────────────────────────
-- Mongo: findOneAndUpdate({ _id, clockOut: null }, {...})
-- A second submission updates nothing and returns no row.
create or replace function attendance_clock_out(p jsonb)
returns setof attendance
language plpgsql as $$
begin
  return query
  update attendance set
    clock_out           = p->'clock_out',
    working_minutes     = coalesce((p->>'working_minutes')::integer, 0),
    status              = p->>'status',
    verification_status = p->>'verification_status',
    is_test_record      = coalesce((p->>'is_test_record')::boolean, attendance.is_test_record)
  where id = p->>'id'
    and clock_out is null
  returning *;
end;
$$;

-- ─── Leave approval ─────────────────────────────────────────────────────────
-- Mongo: bulkWrite of updateOne({employee,date}, {$setOnInsert}, {upsert:true})
-- Marks each day as on-leave without ever overwriting a real punch.
create or replace function mark_leave_days(rows jsonb)
returns integer
language plpgsql as $$
declare
  inserted integer;
begin
  insert into attendance (
    id, employee_id, employee_code, employee_name, mobile, department,
    office_location_id, shift_id, date, date_at, status, verification_status
  )
  select
    r->>'id', r->>'employee_id', r->>'employee_code', r->>'employee_name',
    coalesce(r->>'mobile', ''), coalesce(r->>'department', ''),
    r->>'office_location_id', nullif(r->>'shift_id', ''),
    r->>'date', (r->>'date_at')::timestamptz, 'on_leave', 'verified'
  from jsonb_array_elements(rows) as r
  on conflict (employee_id, date) do nothing;
  get diagnostics inserted = row_count;
  return inserted;
end;
$$;

-- ─── QR usage ───────────────────────────────────────────────────────────────
-- Mongo: updateOne({_id}, { $inc: { scanCount: 1 }, $push: { usages: {...} } })
create or replace function record_qr_usage(p_id text, usage jsonb)
returns void
language sql as $$
  update qr_codes
     set scan_count = scan_count + 1,
         usages     = usages || jsonb_build_array(usage)
   where id = p_id;
$$;

-- ─── OTP expiry sweep ───────────────────────────────────────────────────────
-- Postgres has no TTL index. Mongo reaped OTP rows an hour past expiry; this
-- reproduces that and is called on a schedule (pg_cron where available, or
-- from the application on a timer).
create or replace function purge_expired_otps()
returns integer
language plpgsql as $$
declare
  removed integer;
begin
  delete from otp_verifications where expires_at < now() - interval '1 hour';
  get diagnostics removed = row_count;
  return removed;
end;
$$;

-- ─── Aggregations ───────────────────────────────────────────────────────────
-- Replaces the Mongo aggregation pipeline behind the admin report. Returning a
-- table keeps the shape the controller already maps over.
create or replace function attendance_report(
  p_from text,
  p_to text,
  p_office text default null,
  p_department text default null
)
returns table (
  employee_id text,
  employee_code text,
  employee_name text,
  department text,
  present_days bigint,
  half_days bigint,
  late_arrivals bigint,
  leave_days bigint,
  absent_days bigint,
  pending_review bigint,
  total_working_minutes bigint,
  recorded_days bigint
)
language sql stable as $$
  select
    a.employee_id,
    min(a.employee_code)  as employee_code,
    min(a.employee_name)  as employee_name,
    min(a.department)     as department,
    count(*) filter (where a.status in ('present','late'))        as present_days,
    count(*) filter (where a.status = 'half_day')                 as half_days,
    count(*) filter (where a.status = 'late')                     as late_arrivals,
    count(*) filter (where a.status = 'on_leave')                 as leave_days,
    count(*) filter (where a.status = 'absent')                   as absent_days,
    count(*) filter (where a.verification_status = 'pending_review') as pending_review,
    coalesce(sum(a.working_minutes), 0)                           as total_working_minutes,
    count(*)                                                      as recorded_days
  from attendance a
  where a.date between p_from and p_to
    and (p_office is null     or a.office_location_id = p_office)
    and (p_department is null or a.department = p_department)
  group by a.employee_id
  order by min(a.employee_code);
$$;

-- Seven-day trend for the admin overview.
create or replace function attendance_trend(p_dates text[])
returns table (date text, present bigint, late bigint, half_day bigint)
language sql stable as $$
  select
    a.date,
    count(*) filter (where a.status in ('present','late')) as present,
    count(*) filter (where a.status = 'late')              as late,
    count(*) filter (where a.status = 'half_day')          as half_day
  from attendance a
  where a.date = any (p_dates)
  group by a.date;
$$;

-- Today's attendance split by department.
create or replace function attendance_by_department(p_date text)
returns table (department text, present bigint, total bigint)
language sql stable as $$
  select
    coalesce(nullif(a.department, ''), 'Unassigned') as department,
    count(*) filter (where a.status in ('present','late')) as present,
    count(*) as total
  from attendance a
  where a.date = p_date
  group by 1
  order by 2 desc
  limit 8;
$$;

-- Employee counts per department / office / shift, replacing three near
-- identical Mongo aggregates.
create or replace function employee_counts(p_group text)
returns table (key text, count bigint)
language plpgsql stable as $$
begin
  if p_group = 'department' then
    return query
      select coalesce(nullif(e.department, ''), 'Unassigned'), count(*)
      from employees e where e.is_active group by 1 order by 1;
  elsif p_group = 'office' then
    return query
      select e.office_location_id, count(*)
      from employees e where e.is_active group by 1;
  elsif p_group = 'shift' then
    return query
      select e.shift_id, count(*)
      from employees e where e.is_active and e.shift_id is not null group by 1;
  else
    raise exception 'employee_counts: unknown grouping %', p_group;
  end if;
end;
$$;
