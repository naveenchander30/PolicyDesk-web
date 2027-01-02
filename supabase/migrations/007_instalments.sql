-- PolicyDesk: instalments and renewals
--
-- Run this after 006. It is safe to run more than once, and it either finishes
-- completely or changes nothing.
--
-- After this file:
--   * a policy can have its payments created by itself, from its premium,
--     frequency and first due date. Policies that are there already keep working
--     as before until an agent switches this on
--   * a new premium or frequency changes only instalments that are still to come
--   * a policy that was paused goes on from the day it is resumed
--   * a policy can follow an earlier one, so that renewals are not asked for twice

begin;

-- All of them at once and always in this order, so that this file cannot stand in
-- the way of another one that waits for the rest.
lock table public.policies, public.payments in access exclusive mode;

-- =========================================================================
-- 1. What a policy says about its instalments
--    due_date is the first instalment. The later ones are counted from it.
-- =========================================================================
alter table public.policies
  add column if not exists starts_on         date,
  -- For policies that are paid for a shorter time than they run.
  add column if not exists last_premium_on   date,
  add column if not exists auto_instalments  boolean not null default false,
  -- Kept by the database. The day of the month that is meant, so that 31 January
  -- is followed by 28 February and then by 31 March again.
  add column if not exists due_day           smallint,
  -- Kept by the database. Everything before this day is done, also instalments
  -- that an agent deleted.
  add column if not exists instalments_from  date,
  -- Kept by the database. Instalments from this day until the policy was resumed were
  -- not asked for, because it was paused. The agent can still add them.
  add column if not exists missed_from       date,
  add column if not exists renews_policy_id  uuid,
  -- The end date for which the agent said that there will be no renewal.
  add column if not exists renewal_closed_for date;

alter table public.policies
  drop constraint if exists policies_new_dates_are_real,
  drop constraint if exists policies_start_before_end,
  drop constraint if exists policies_instalments_are_complete,
  drop constraint if exists policies_renews_another,
  drop constraint if exists policies_renews_policy_id_fkey;

alter table public.policies
  add constraint policies_new_dates_are_real
    check (isfinite(starts_on) and isfinite(last_premium_on) and isfinite(renewal_closed_for)),
  add constraint policies_start_before_end
    check (starts_on <= expires_on),
  add constraint policies_instalments_are_complete
    check (not auto_instalments or (premium_amount is not null and frequency is not null and due_date is not null)),
  add constraint policies_renews_another
    check (renews_policy_id <> id),
  add constraint policies_renews_policy_id_fkey foreign key (renews_policy_id, owner_id)
    references public.policies (id, owner_id) on delete set null (renews_policy_id);

-- A policy is renewed once.
create unique index if not exists idx_policies_renews on public.policies (renews_policy_id);
create index if not exists idx_policies_expires on public.policies (owner_id, expires_on);

-- The day of the schedule that a payment stands for. Empty for payments that an
-- agent made. It stays when the due date is corrected.
alter table public.payments add column if not exists instalment_on date;
create unique index if not exists idx_payments_instalment on public.payments (policy_id, instalment_on);

-- =========================================================================
-- 2. The schedule
-- =========================================================================

-- Today in India. The setting is for tests, and cannot be reached over the data API.
create or replace function public.india_today() returns date
language sql stable
set search_path = ''
as $$
  select coalesce(
    nullif(current_setting('policydesk.today', true), '')::date,
    (now() at time zone 'Asia/Kolkata')::date
  )
$$;

create or replace function public.months_between_instalments(p_frequency text) returns integer
language sql immutable
set search_path = ''
as $$
  select case p_frequency when 'monthly' then 1 when 'quarterly' then 3 when 'half_yearly' then 6 when 'yearly' then 12 end
$$;

-- The first instalment on or after a day. Empty when a single premium is before it.
create or replace function public.instalment_day(p_first date, p_day integer, p_frequency text, p_from date) returns date
language plpgsql immutable
set search_path = ''
as $$
declare
  step constant integer := public.months_between_instalments(p_frequency);
  -- One step too early at most, whatever the days of the month are.
  steps integer;
  month date;
  result date;
begin
  if p_from <= p_first then
    return p_first;
  elsif step is null or p_first is null or p_day is null or p_from is null then
    return null;
  end if;
  steps := greatest(1, (
    (extract(year from p_from) - extract(year from p_first)) * 12 + extract(month from p_from) - extract(month from p_first)
  )::integer / step);
  loop
    month := date_trunc('month', p_first)::date + make_interval(months => steps * step);
    result := month + least(p_day, extract(day from month + interval '1 month' - interval '1 day')::integer) - 1;
    exit when result >= p_from;
    steps := steps + 1;
  end loop;
  return result;
end
$$;

-- How far ahead instalments are created. Yearly ones for the next ten years would
-- only be in the way.
-- Keep the upgraded definition when this file is applied again on its own.
do $upgrade$
begin
if to_regprocedure('public.company_for(text)') is null then
create or replace function public.instalments_until(p_policy public.policies) returns date
language sql stable
set search_path = ''
as $$
  select least(public.india_today() + 60, p_policy.expires_on - 1, p_policy.last_premium_on)
$$;
end if;
end
$upgrade$;

-- An agent's own payment counts as the instalment when it is due within ten days of
-- it and has the same amount. Any other amount may be for something else, and must not
-- take the place of a premium. Two instalments are at least 28 days apart, so no
-- payment counts for both.
create or replace function public.has_payment_near(p_policy_id uuid, p_day date) returns boolean
language sql stable
set search_path = ''
as $$
  select exists (
    select 1 from public.payments a join public.policies p on p.id = a.policy_id
    where a.policy_id = p_policy_id and coalesce(a.instalment_on, a.due_date) between p_day - 10 and p_day + 10
      and (a.instalment_on is not null or a.amount_due = p.premium_amount)
  )
$$;

-- =========================================================================
-- 3. Creating instalments
-- =========================================================================

-- Adds those between two days that are not there yet. Afterwards nothing before
-- done_until is left to do.
create or replace function public.add_instalments(
  p_policy public.policies, p_from date, p_until date, out created integer, out done_until date
)
language plpgsql
set search_path = ''
as $$
declare
  day date;
begin
  created := 0;
  done_until := p_from;
  loop
    day := public.instalment_day(p_policy.due_date, p_policy.due_day, p_policy.frequency, done_until);
    exit when day is null or day > p_until;
    if not public.has_payment_near(p_policy.id, day) then
      if created = 120 then
        raise exception 'This would create more than 120 instalments at once. Choose a later first due date.';
      end if;
      insert into public.payments (owner_id, policy_id, amount_due, due_date, instalment_on)
      values (p_policy.owner_id, p_policy.id, p_policy.premium_amount, day, day);
      created := created + 1;
    end if;
    done_until := day + 1;
  end loop;
end
$$;

create or replace function public.create_instalments(p_policy_id uuid) returns integer
language plpgsql
set search_path = ''
as $$
declare
  p public.policies;
  added record;
begin
  -- Whoever comes second waits here, and then finds nothing left to do.
  select * into p from public.policies where id = p_policy_id for update;
  if not found or not p.auto_instalments or p.status is distinct from 'active' then
    return 0;
  end if;

  select * into added from public.add_instalments(p, p.instalments_from, public.instalments_until(p));
  update public.policies set instalments_from = added.done_until
  where id = p.id and instalments_from is distinct from added.done_until;
  return added.created;
end
$$;

-- The last day of the pause that has an instalment, or could have one.
create or replace function public.missed_until(p_policy public.policies) returns date
language sql stable
set search_path = ''
as $$
  select least(public.india_today() - 1, public.instalments_until(p_policy))
$$;

-- Asks for the instalments of the time in which the policy was paused, when the agent
-- wants them. Calling it again adds nothing.
create or replace function public.add_missed_instalments(p_policy_id uuid) returns integer
language plpgsql
set search_path = ''
as $$
declare
  p public.policies;
  added record;
begin
  select * into p from public.policies where id = p_policy_id for update;
  if not found or not p.auto_instalments or p.status is distinct from 'active' or p.missed_from is null then
    return 0;
  end if;
  select * into added from public.add_instalments(p, p.missed_from, public.missed_until(p));
  update public.policies set missed_from = null where id = p.id;
  return added.created;
end
$$;

-- For all policies of the agent, or of everyone when the database itself calls it
-- every night. Running it again, or twice at the same time, adds nothing. A request
-- is stopped after 8 seconds and would then have done nothing, so for an agent this
-- stops after about 300 payments. Calling it until it answers 0 creates all of them.
create or replace function public.ensure_instalments() returns integer
language plpgsql
set search_path = ''
as $$
declare
  next_policy uuid;
  created integer := 0;
begin
  for next_policy in
    select p.id from public.policies p
    where p.auto_instalments and p.status = 'active'
      and (p.owner_id = (select auth.uid()) or (select auth.uid()) is null)
      and p.instalments_from <= public.instalments_until(p)
    order by p.id
  loop
    if (select auth.uid()) is null then
      begin
        created := created + public.create_instalments(next_policy);
      exception when others then
        -- The agent gets the reason when the app asks for this policy.
        raise warning 'No payments were created for policy %: %', next_policy, sqlerrm;
      end;
    else
      created := created + public.create_instalments(next_policy);
      exit when created >= 300;
    end if;
  end loop;
  return created;
end
$$;

-- =========================================================================
-- 4. When an agent changes the policy, in whichever app
-- =========================================================================
-- Keep the upgraded definition when this file is applied again on its own.
do $upgrade$
begin
if to_regprocedure('public.company_for(text)') is null then
create or replace function public.follow_policy() returns trigger
language plpgsql
set search_path = ''
as $$
declare
  is_on constant boolean := new.auto_instalments and new.status is not distinct from 'active';
  -- Not the first time that they are switched on, which begins with the first due date.
  is_resumed constant boolean := tg_op = 'UPDATE' and is_on
    and ((old.auto_instalments and old.status is distinct from 'active') or (not old.auto_instalments and old.instalments_from is not null));
  has_new_date constant boolean := tg_op = 'INSERT' or new.due_date is distinct from old.due_date;
  first_day date := new.due_date;
  day_of_month integer := new.due_day;
  start_from date := coalesce(new.instalments_from, new.due_date);
  missed date := new.missed_from;
  removed_from date;
  latest date;
begin
  if new.due_date is null then
    -- Nothing to count from. The instalments still to come go away below.
    day_of_month := null;
  elsif has_new_date or day_of_month is null or new.starts_on is distinct from old.starts_on then
    -- 28 February in a policy that began on a 31st means the end of each month.
    day_of_month := extract(day from new.due_date);
    if extract(day from new.due_date + 1) = 1 and extract(day from new.starts_on) > day_of_month then
      day_of_month := extract(day from new.starts_on);
    end if;
  end if;

  if tg_op = 'UPDATE' then
    -- Only what is still to come and not paid, not even in part.
    with removed as (
      delete from public.payments a
      where a.policy_id = new.id and a.instalment_on is not null
        and a.status = 'pending' and coalesce(a.amount_paid, 0) = 0
        and a.due_date > public.india_today() and a.instalment_on > public.india_today()
        and (
          not is_on or has_new_date
          or new.frequency is distinct from old.frequency
          or day_of_month is distinct from old.due_day
          or a.instalment_on >= new.expires_on
          or a.instalment_on > new.last_premium_on
        )
      returning a.instalment_on
    )
    select min(instalment_on) into removed_from from removed;
    start_from := least(start_from, removed_from);

    if has_new_date then
      -- A first day after everything that is there is taken as it is. An earlier one
      -- moves the days, but does not ask again for a time that already had its instalment.
      select max(a.instalment_on) into latest from public.payments a where a.policy_id = new.id;
      start_from := new.due_date;
      if new.due_date <= latest then
        start_from := latest + coalesce(make_interval(months => public.months_between_instalments(new.frequency)) - interval '10 days', '1 day');
      end if;
    elsif new.frequency is distinct from old.frequency and start_from > new.due_date then
      -- The new frequency begins when the next premium of the old one would have been due.
      first_day := coalesce(public.instalment_day(old.due_date, old.due_day, old.frequency, start_from), new.due_date);
      start_from := greatest(start_from, first_day);
    end if;

    if is_on and new.premium_amount is distinct from old.premium_amount then
      -- An amount that the agent set by hand for one instalment stays.
      update public.payments a set amount_due = new.premium_amount
      where a.policy_id = new.id and a.instalment_on is not null
        and a.status = 'pending' and coalesce(a.amount_paid, 0) = 0
        and a.due_date > public.india_today()
        and a.amount_due is not distinct from old.premium_amount;
    end if;

    -- Whether the premiums of the pause have to be paid is something only the agent knows.
    if is_resumed and start_from < public.india_today() then
      missed := start_from;
      start_from := public.india_today();
    end if;
  end if;

  -- Empty until the instalments are switched on for the first time.
  if not is_on and new.instalments_from is null then
    start_from := null;
  end if;
  update public.policies p
  set due_date = first_day, due_day = day_of_month, instalments_from = start_from, missed_from = missed
  where p.id = new.id
    and (p.due_date, p.due_day, p.instalments_from, p.missed_from) is distinct from (first_day, day_of_month, start_from, missed);
  if is_on then
    perform public.create_instalments(new.id);
  end if;
  return null;
end
$$;
end if;
end
$upgrade$;

-- Not for changes that this trigger makes itself.
create or replace trigger follow_new_policy
  after insert on public.policies
  for each row when (new.auto_instalments and pg_trigger_depth() = 0)
  execute function public.follow_policy();

create or replace trigger follow_policy
  after update of premium_amount, frequency, due_date, starts_on, expires_on, last_premium_on, status, auto_instalments
  on public.policies
  for each row when (pg_trigger_depth() = 0)
  execute function public.follow_policy();

-- What saving a policy like this would do to its payments. It really saves it, looks,
-- and takes everything back, so the answer cannot differ from what happens later.
-- Keep the upgraded definition when this file is applied again on its own.
do $upgrade$
begin
if to_regprocedure('public.company_for(text)') is null then
create or replace function public.preview_instalments(p_policy jsonb) returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  before jsonb;
  result jsonb;
  p public.policies;
begin
  begin
    select * into p from public.policies where id = (p_policy ->> 'id')::uuid for update;
    select coalesce(jsonb_object_agg(a.id, jsonb_build_object('due_date', a.due_date, 'amount_due', a.amount_due)), '{}')
      into before from public.payments a where a.policy_id = p.id;

    if p.id is null then
      p := jsonb_populate_record(null::public.policies, p_policy);
      insert into public.policies (
        client_id, insurance_type_id, premium_amount, frequency, due_date, starts_on, expires_on, last_premium_on, status, auto_instalments
      ) values (
        p.client_id, p.insurance_type_id, p.premium_amount, p.frequency, p.due_date, p.starts_on, p.expires_on, p.last_premium_on,
        coalesce(p.status, 'active'), coalesce(p.auto_instalments, false)
      ) returning * into p;
    else
      p := jsonb_populate_record(p, p_policy - array['id', 'owner_id']);
      update public.policies o set
        premium_amount = p.premium_amount, frequency = p.frequency, due_date = p.due_date, starts_on = p.starts_on,
        expires_on = p.expires_on, last_premium_on = p.last_premium_on, status = p.status, auto_instalments = p.auto_instalments
      where o.id = p.id;
    end if;

    select * into p from public.policies where id = p.id;
    result := jsonb_build_object(
      'added', (
        select coalesce(jsonb_agg(jsonb_build_object('due_date', a.due_date, 'amount_due', a.amount_due) order by a.due_date), '[]')
        from public.payments a where a.policy_id = p.id and not before ? a.id::text
      ),
      'removed', (
        select coalesce(jsonb_agg(b.value order by b.value ->> 'due_date'), '[]')
        from jsonb_each(before) b where not exists (select 1 from public.payments a where a.id = b.key::uuid)
      ),
      'changed', (
        select coalesce(jsonb_agg(jsonb_build_object('due_date', a.due_date, 'amount_due', a.amount_due) order by a.due_date), '[]')
        from public.payments a
        where a.policy_id = p.id and (before -> a.id::text ->> 'amount_due')::numeric is distinct from a.amount_due and before ? a.id::text
      ),
      -- What was not asked for while the policy was paused. add_missed_instalments() adds it.
      'missed', (
        with recursive missed (day) as (
          select public.instalment_day(p.due_date, p.due_day, p.frequency, p.missed_from)
          where p.auto_instalments and p.status = 'active' and p.missed_from is not null
          union all
          select public.instalment_day(p.due_date, p.due_day, p.frequency, m.day + 1) from missed m where m.day <= public.missed_until(p)
        )
        select coalesce(jsonb_agg(jsonb_build_object('due_date', m.day, 'amount_due', p.premium_amount) order by m.day), '[]')
        from missed m where m.day <= public.missed_until(p) and not public.has_payment_near(p.id, m.day)
      ),
      -- The agent's own payments that count as an instalment, so that none is added for them.
      'counted', (
        select coalesce(jsonb_agg(jsonb_build_object('due_date', a.due_date, 'amount_due', a.amount_due) order by a.due_date), '[]')
        from public.payments a
        where p.auto_instalments and a.policy_id = p.id and a.instalment_on is null and a.due_date >= p.due_date - 10
          and a.amount_due = p.premium_amount
          and public.instalment_day(p.due_date, p.due_day, p.frequency, a.due_date - 10) between a.due_date - 10 and a.due_date + 10
      ),
      -- The agent's own payments close to one that is added, with another amount. Perhaps they were meant to be it.
      'near', (
        select coalesce(jsonb_agg(jsonb_build_object('due_date', a.due_date, 'amount_due', a.amount_due) order by a.due_date), '[]')
        from public.payments a
        where a.policy_id = p.id and a.instalment_on is null and a.amount_due is distinct from p.premium_amount
          and exists (
            select 1 from public.payments n
            where n.policy_id = p.id and not before ? n.id::text and n.instalment_on between a.due_date - 10 and a.due_date + 10
          )
      ),
      'next_day', case when p.auto_instalments and p.status = 'active' then (
        select d.day
        from (select public.instalment_day(p.due_date, p.due_day, p.frequency, p.instalments_from) as day) d
        where d.day < coalesce(p.expires_on, 'infinity') and d.day <= coalesce(p.last_premium_on, 'infinity')
      ) end
    );
    raise exception using errcode = 'PD001';
  exception when sqlstate 'PD001' then
    return result;
  end;
end
$$;
end if;
end
$upgrade$;

-- =========================================================================
-- 5. Policies that end
-- =========================================================================

-- Active policies that end between two days and that nobody has renewed or closed.
create or replace function public.open_renewals(p_from date, p_until date)
returns table (
  policy_id uuid, policy_number text, expires_on date, premium_amount numeric, insurance_type text,
  client_id uuid, client_name text, client_phone text
)
language sql stable
set search_path = ''
as $$
  select p.id, p.policy_number, p.expires_on, p.premium_amount, t.name, c.id, c.name, c.phone
  from public.policies p
  join public.clients c on c.id = p.client_id
  join public.insurance_types t on t.id = p.insurance_type_id
  where p.owner_id = (select auth.uid())
    and p.status = 'active' and p.expires_on between p_from and p_until
    and p.renewal_closed_for is distinct from p.expires_on
    and not exists (select 1 from public.policies n where n.renews_policy_id = p.id)
  order by p.expires_on, c.name, p.id
$$;

-- =========================================================================
-- 6. Rights, and the nightly run
-- =========================================================================
revoke all on function
  public.india_today(),
  public.months_between_instalments(text),
  public.instalment_day(date, integer, text, date),
  public.instalments_until(public.policies),
  public.has_payment_near(uuid, date),
  public.add_instalments(public.policies, date, date),
  public.create_instalments(uuid),
  public.missed_until(public.policies),
  public.add_missed_instalments(uuid),
  public.ensure_instalments(),
  public.follow_policy(),
  public.preview_instalments(jsonb),
  public.open_renewals(date, date)
  from public, anon, authenticated;

grant execute on function
  public.india_today(),
  public.months_between_instalments(text),
  public.instalment_day(date, integer, text, date),
  public.instalments_until(public.policies),
  public.has_payment_near(uuid, date),
  public.add_instalments(public.policies, date, date),
  public.create_instalments(uuid),
  public.missed_until(public.policies),
  public.add_missed_instalments(uuid),
  public.ensure_instalments(),
  public.preview_instalments(jsonb),
  public.open_renewals(date, date)
  to authenticated;

-- With the extension pg_cron, new instalments also appear when nobody opens
-- PolicyDesk. Without it, the apps create them when they are opened.
do $$
begin
  if exists (select 1 from pg_catalog.pg_extension where extname = 'pg_cron') then
    -- 00:30 in India. The same name replaces the earlier job.
    execute $job$ select cron.schedule('policydesk-instalments', '0 19 * * *', 'select public.ensure_instalments()') $job$;
  else
    raise notice 'pg_cron is not switched on, so instalments are created when an app is opened.';
  end if;
exception when others then
  raise notice 'The nightly run could not be set up (%). Instalments are created when an app is opened.', sqlerrm;
end
$$;

commit;
