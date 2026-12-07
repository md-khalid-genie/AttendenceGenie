-- Restores Shift's `pre('save')` hook, which has no equivalent once the
-- Mongoose model is gone.
--
-- src/models/Shift.js demoted every other shift whenever one was marked
-- default. Without that, the partial unique index shifts_one_default_idx
-- turns "make this the default shift" into a 409 the admin UI has no way to
-- resolve — the user would have to un-default the old shift first, which no
-- screen offers.
--
-- A trigger is used rather than application code because it then holds for
-- every writer: the API, the SQL data load, and anything run by hand in the
-- dashboard. The recursive UPDATE below re-fires this trigger, but with
-- is_default false, so the body is skipped and there is no loop.

create or replace function shifts_demote_other_defaults()
returns trigger
language plpgsql as $$
begin
  if new.is_default then
    update shifts
       set is_default = false
     where id <> new.id
       and is_default;
  end if;
  return new;
end;
$$;

drop trigger if exists shifts_single_default on shifts;

create trigger shifts_single_default
  before insert or update of is_default on shifts
  for each row
  execute function shifts_demote_other_defaults();
