-- ============================================================================
--  Row Level Security
--
--  Read this before changing it.
--
--  This application does NOT use Supabase Auth. It authenticates with its own
--  JWTs (middleware/auth.js) and talks to Postgres with the service role key
--  from the server only. The service role bypasses RLS by design, so policies
--  here are not the application's access control — role checks in the Express
--  middleware are, and they are unchanged by this migration.
--
--  What RLS buys us is containment: the anon/publishable key is the one that
--  could plausibly leak (it is designed to be public in Supabase's normal
--  usage). With RLS enabled and no policy granting anon anything, a leaked
--  anon key reads nothing. Every table holds employee personal data —
--  attendance photos, GPS coordinates, mobile numbers — so default-deny is
--  the only defensible setting.
--
--  Writing permissive policies for `authenticated` would be worse than
--  useless here: no end user ever holds a Supabase session, so such a policy
--  could only ever widen exposure.
-- ============================================================================

do $$
declare t text;
begin
  foreach t in array array[
    'office_locations','shifts','users','employees','qr_codes',
    'otp_verifications','background_references','attendance',
    'leave_requests','attendance_corrections','holidays','audit_logs'
  ] loop
    execute format('alter table %I enable row level security', t);
    -- Force RLS even for the table owner, so a mis-scoped connection cannot
    -- quietly read everything.
    execute format('alter table %I force row level security', t);

    -- Explicitly strip the API roles. Supabase grants these by default on new
    -- tables; left in place they would be the hole RLS is meant to close.
    execute format('revoke all on table %I from anon, authenticated', t);
  end loop;
end $$;

-- No policies are created. Default-deny is intentional: with RLS enabled and
-- zero policies, anon and authenticated can read and write nothing, while the
-- service role the backend uses is unaffected.
--
-- If a future feature ever needs direct browser access to Supabase, add a
-- narrow policy for that table and that table only, and make sure the
-- application's own role checks still run.
