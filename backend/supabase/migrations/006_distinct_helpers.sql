-- Replaces Model.distinct(field) for the columns the app actually asks for.
--
-- A plain PostgREST select is capped at 1000 rows, so computing DISTINCT in
-- the client silently returns an incomplete list once a table passes that
-- size — audit_logs crosses it within days. Doing it in SQL is both correct
-- and an index scan instead of a full column transfer.
--
-- Named per column rather than taking table/column as text, so no identifier
-- ever reaches dynamic SQL.

create or replace function audit_log_actions()
returns setof text
language sql
stable
security definer
set search_path = public
as $$
  select distinct action from audit_logs where action is not null order by 1;
$$;

create or replace function employee_departments()
returns setof text
language sql
stable
security definer
set search_path = public
as $$
  select distinct department from employees where department is not null order by 1;
$$;

-- RLS is default-deny and only the service role reaches these, but revoking
-- explicitly keeps the anon key from gaining a read path through a function.
revoke all on function audit_log_actions() from anon, authenticated;
revoke all on function employee_departments() from anon, authenticated;
