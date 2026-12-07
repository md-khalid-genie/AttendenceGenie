# Your MongoDB data, as PostgreSQL

All 1028 rows exported from MongoDB on 2026-12-05, verified row-for-row
against the source before MongoDB was removed from the project.

`../004_data.sql` is the same data as one file. These numbered files are the
same thing split per table, because 641 KB in one paste is awkward.

## What is already loaded

The reference data your app needs to *run* is already in Supabase:

| file | rows | loaded |
|---|---|---|
| 01_office_locations | 1 | yes |
| 02_shifts | 2 | yes |
| 03_users | 4 | yes |
| 04_employees | 10 | yes |
| 06_background_references | 2 | yes |
| 09_leave_requests | 2 | yes |
| 10_attendance_corrections | 1 | yes |
| 11_holidays | 7 | yes |
| **05_qr_codes** | **109** | **no** |
| **07_attendance** | **164** | **no** |
| **08_otp_verifications** | **84** | **no** |
| **12_audit_logs** | **642** | **no** |
| 13_back_references | 20 updates | partial |

So the application works once the service-role key is set. What is missing is
**history** — past punches, QR usage logs, spent OTPs, the audit trail.

## Loading the rest

Supabase dashboard → **SQL Editor** → paste a file → Run. In numbered order;
the order satisfies the foreign keys, and `13_back_references.sql` goes last.

Every statement is `insert ... on conflict (id) do update`, so running a file
twice is safe and re-running after a partial load finishes the job rather than
failing on duplicates.

If you would rather not paste: put the database connection string from
**Project Settings → Database → Connection string → URI** in a shell and run

    psql "<that URI>" -f ../004_data.sql

which loads everything in one go.

## Checking it worked

```sql
select 'office_locations' t, count(*) from office_locations
union all select 'shifts',                 count(*) from shifts
union all select 'users',                  count(*) from users
union all select 'employees',              count(*) from employees
union all select 'qr_codes',               count(*) from qr_codes
union all select 'background_references',   count(*) from background_references
union all select 'attendance',             count(*) from attendance
union all select 'otp_verifications',      count(*) from otp_verifications
union all select 'leave_requests',         count(*) from leave_requests
union all select 'attendance_corrections', count(*) from attendance_corrections
union all select 'holidays',               count(*) from holidays
union all select 'audit_logs',             count(*) from audit_logs
order by 1;
```

Expected: 1, 2, 4, 10, 109, 2, 164, 84, 2, 1, 7, 642.

`08_otp_verifications.sql` is the one you can skip without losing anything —
every row is a one-time code that expired within five minutes of being issued.
