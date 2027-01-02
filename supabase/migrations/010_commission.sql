-- PolicyDesk: commission
--
-- Run this after 009. It is safe to run more than once, and it either finishes
-- completely or changes nothing.
--
-- After this file:
--   * a policy can name its insurer, and rates can be set for an insurer, for one
--     of its types of insurance, or for a single policy
--   * a premium that is marked as paid notes the commission to expect, with the
--     rates of that day, so that a new rate does not rewrite the past. A payment that
--     is brought back or marked as paid again gets the same rates again
--   * what an insurer paid is entered by hand and compared per insurer and month
--
-- Where something is missing, no commission is made up: commission_gaps() names it.

begin;

-- All of them at once and always in this order, so that this file cannot stand in
-- the way of another one that waits for the rest.
lock table public.insurance_types, public.policies, public.payments in access exclusive mode;

-- =========================================================================
-- 1. Tables
-- =========================================================================
create table if not exists public.insurers (
  id         uuid primary key default gen_random_uuid(),
  owner_id   uuid not null default auth.uid() references auth.users (id),
  name       text not null check (public.search_key(name) <> ''),
  import_id  uuid,
  created_at timestamptz not null default now(),
  unique (id, owner_id)
);
-- "HDFC Life" and "hdfc life " are one insurer.
create unique index if not exists idx_insurers_name on public.insurers (owner_id, public.search_key(name));
create index if not exists idx_insurers_import on public.insurers (import_id) where import_id is not null;
alter table public.insurers drop constraint if exists insurers_import_id_fkey;
alter table public.insurers add constraint insurers_import_id_fkey
  foreign key (import_id, owner_id) references public.imports (id, owner_id) on delete set null (import_id);

alter table public.policies add column if not exists insurer_id uuid;
alter table public.policies drop constraint if exists policies_insurer_id_fkey;
alter table public.policies add constraint policies_insurer_id_fkey
  foreign key (insurer_id, owner_id) references public.insurers (id, owner_id);
create index if not exists idx_policies_insurer on public.policies (insurer_id);

create table if not exists public.commission_rates (
  id                uuid primary key default gen_random_uuid(),
  owner_id          uuid not null default auth.uid() references auth.users (id),
  -- Either one policy, or an insurer with or without a type of insurance.
  policy_id         uuid,
  insurer_id        uuid,
  insurance_type_id uuid,
  -- Percent of the premium without tax.
  first_year_rate   numeric(6, 3) not null check (first_year_rate between 0 and 100),
  renewal_rate      numeric(6, 3) not null check (renewal_rate between 0 and 100),
  -- The tax that is inside the premiums as they are entered. No commission is paid on it.
  gst_percent       numeric(5, 2) not null default 0 check (gst_percent between 0 and 100),
  created_at        timestamptz not null default now(),
  constraint commission_rates_for_one_thing check (
    (policy_id is null) <> (insurer_id is null) and (insurance_type_id is null or insurer_id is not null)
  ),
  constraint commission_rates_policy_id_fkey foreign key (policy_id, owner_id)
    references public.policies (id, owner_id) on delete cascade,
  constraint commission_rates_insurer_id_fkey foreign key (insurer_id, owner_id)
    references public.insurers (id, owner_id) on delete cascade,
  constraint commission_rates_insurance_type_id_fkey foreign key (insurance_type_id, owner_id)
    references public.insurance_types (id, owner_id) on delete cascade
);
create unique index if not exists idx_commission_rates_policy  on public.commission_rates (owner_id, policy_id) where policy_id is not null;
create unique index if not exists idx_commission_rates_insurer on public.commission_rates (owner_id, insurer_id) where insurance_type_id is null;
create unique index if not exists idx_commission_rates_type    on public.commission_rates (owner_id, insurer_id, insurance_type_id) where insurance_type_id is not null;
create index if not exists idx_commission_rates_of_policy  on public.commission_rates (policy_id);
create index if not exists idx_commission_rates_of_insurer on public.commission_rates (insurer_id);
create index if not exists idx_commission_rates_insurance_type on public.commission_rates (insurance_type_id);

-- One row per paid premium. The database writes it. Both rates of that day are kept,
-- because a corrected start date can move a premium to the other year.
create table if not exists public.commission_expected (
  payment_id    uuid primary key,
  owner_id      uuid not null default auth.uid() references auth.users (id),
  policy_id     uuid not null,
  insurer_id    uuid not null,
  -- The day the premium was paid. Its month is the month of the commission.
  earned_on     date not null,
  premium       numeric(10, 2) not null,
  gst_percent   numeric(5, 2) not null,
  first_year_rate numeric(6, 3) not null,
  renewal_rate  numeric(6, 3) not null,
  is_first_year boolean not null,
  rate          numeric(6, 3) generated always as (case when is_first_year then first_year_rate else renewal_rate end) stored,
  amount        numeric(10, 2) generated always as (
    round(premium / (1 + gst_percent / 100) * case when is_first_year then first_year_rate else renewal_rate end / 100, 2)
  ) stored,
  constraint commission_expected_payment_id_fkey foreign key (payment_id, owner_id)
    references public.payments (id, owner_id) on delete cascade,
  constraint commission_expected_policy_id_fkey foreign key (policy_id, owner_id)
    references public.policies (id, owner_id) on delete cascade,
  constraint commission_expected_insurer_id_fkey foreign key (insurer_id, owner_id)
    references public.insurers (id, owner_id)
);
create index if not exists idx_commission_expected_month   on public.commission_expected (owner_id, earned_on);
create index if not exists idx_commission_expected_policy  on public.commission_expected (policy_id);
create index if not exists idx_commission_expected_insurer on public.commission_expected (insurer_id);

create table if not exists public.commission_received (
  id          uuid primary key default gen_random_uuid(),
  owner_id    uuid not null default auth.uid() references auth.users (id),
  insurer_id  uuid not null,
  received_on date not null check (isfinite(received_on)),
  -- The first day of the month that the insurer paid for.
  for_month   date not null check (isfinite(for_month) and extract(day from for_month) = 1),
  -- Before tax was held back. Negative when an insurer takes commission back.
  amount      numeric(10, 2) not null check (amount <> 0 and amount <> 'NaN'),
  -- Held back as TDS. The agent was paid amount - tds.
  tds         numeric(10, 2) not null default 0 check (tds between 0 and greatest(amount, 0)),
  notes       text,
  created_at  timestamptz not null default now(),
  constraint commission_received_insurer_id_fkey foreign key (insurer_id, owner_id)
    references public.insurers (id, owner_id)
);
create index if not exists idx_commission_received_month   on public.commission_received (owner_id, for_month);
create index if not exists idx_commission_received_insurer on public.commission_received (insurer_id);

-- =========================================================================
-- 2. The commission to expect
-- =========================================================================

-- Whether a premium that was due on a day belongs to the first year of a policy.
-- Empty when the policy has no start date.
create or replace function public.is_first_year(p_policy public.policies, p_day date) returns boolean
language sql stable
set search_path = ''
as $$
  select case
    -- A policy that follows another one is in its renewal years from the start.
    when p_policy.renews_policy_id is not null then false
    -- A renewal premium can be due a few days before the year is over.
    when p_day >= s.renewed_on - 7 and p_day < s.renewed_on then
      -- The last monthly premium of the first year can be due in these days as well. The next one is, when the
      -- premiums fall due before the day the policy began.
      p_policy.frequency is not distinct from 'monthly' and not exists (
        select 1 from public.payments a
        where a.policy_id = p_policy.id and a.due_date >= s.began_on - 7 and a.due_date < s.began_on
      )
    else p_day < s.renewed_on
  end
  from (
    select b.began_on, (b.began_on + interval '1 year')::date as renewed_on
    from (select coalesce(p_policy.starts_on, p_policy.signed_on) as began_on) b
  ) s
$$;

-- The rates for a premium of a policy that was due on a day, or what is missing to
-- know them. The rate of the policy goes first, then the one of the insurer for this
-- type, then the one of the insurer.
-- Keep the upgraded definition when this file is applied again on its own.
do $upgrade$
begin
if to_regprocedure('public.company_for(text)') is null then
create or replace function public.commission_terms(
  p_policy_id uuid, p_day date,
  out missing text, out insurer_id uuid, out first_year_rate numeric, out renewal_rate numeric, out gst_percent numeric,
  out is_first_year boolean
)
language plpgsql stable
set search_path = ''
as $$
declare
  p public.policies;
  r public.commission_rates;
begin
  select * into p from public.policies o where o.id = p_policy_id;
  insurer_id := p.insurer_id;
  if p.insurer_id is null then
    missing := 'insurer';
    return;
  end if;

  select * into r from public.commission_rates c
  where c.owner_id = p.owner_id
    and (c.policy_id = p.id or (c.insurer_id = p.insurer_id and coalesce(c.insurance_type_id, p.insurance_type_id) = p.insurance_type_id))
  order by c.policy_id is null, c.insurance_type_id is null
  limit 1;
  if not found then
    missing := 'rate';
    return;
  end if;

  is_first_year := public.is_first_year(p, p_day);
  if is_first_year is null then
    if r.first_year_rate <> r.renewal_rate then
      missing := 'start';
      return;
    end if;
    is_first_year := false;
  end if;
  first_year_rate := r.first_year_rate;
  renewal_rate := r.renewal_rate;
  gst_percent := r.gst_percent;
end
$$;
end if;
end
$upgrade$;

-- The commission that was noted for a payment before it was deleted or marked as not
-- paid. Not when its policy has another insurer or type since: then it was wrong.
create or replace function public.earlier_commission(p_payment public.payments) returns public.commission_expected
language sql stable
set search_path = ''
as $$
  select e
  from public.payment_history h
  join public.policies p on p.id = p_payment.policy_id
  cross join lateral jsonb_populate_record(null::public.commission_expected, h.commission) e
  where h.payment_id = p_payment.id and h.owner_id = p_payment.owner_id and h.commission is not null
    and e.insurer_id = p.insurer_id and (h.commission ->> 'insurance_type_id')::uuid = p.insurance_type_id
  order by h.happened_at desc
  limit 1
$$;

-- Notes the commission of a paid payment that has none. With the rates that were
-- noted for it before, unless p_anew says that they were wrong.
create or replace function public.note_commission(p_payment public.payments, p_anew boolean default false) returns boolean
language plpgsql
set search_path = ''
as $$
declare
  p public.policies;
  terms record;
  earlier public.commission_expected;
begin
  if p_payment.paid_on is null or coalesce(p_payment.amount_paid, 0) <= 0 then
    return false;
  end if;
  if not p_anew then
    earlier := public.earlier_commission(p_payment);
  end if;
  if earlier.payment_id is not null then
    select * into p from public.policies o where o.id = p_payment.policy_id;
    select null as missing, earlier.insurer_id, earlier.first_year_rate, earlier.renewal_rate, earlier.gst_percent,
      coalesce(public.is_first_year(p, coalesce(p_payment.due_date, p_payment.paid_on)), earlier.is_first_year) as is_first_year
      into terms;
  else
    select * into terms from public.commission_terms(p_payment.policy_id, coalesce(p_payment.due_date, p_payment.paid_on));
  end if;
  if terms.missing is not null then
    return false;
  end if;

  insert into public.commission_expected (
    payment_id, owner_id, policy_id, insurer_id, earned_on, premium, gst_percent, first_year_rate, renewal_rate, is_first_year
  ) values (
    p_payment.id, p_payment.owner_id, p_payment.policy_id, terms.insurer_id, p_payment.paid_on, p_payment.amount_paid,
    terms.gst_percent, terms.first_year_rate, terms.renewal_rate, terms.is_first_year
  )
  on conflict (payment_id) do nothing;
  return found;
end
$$;

create or replace function public.keep_commission() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.status <> 'paid' then
    delete from public.commission_expected e where e.payment_id = new.id;
    return null;
  end if;
  -- A correction keeps the rates that were right on that day.
  update public.commission_expected e
  set earned_on = coalesce(new.paid_on, e.earned_on), premium = new.amount_paid,
    is_first_year = coalesce(public.is_first_year(p, coalesce(new.due_date, new.paid_on)), e.is_first_year)
  from public.policies p
  where e.payment_id = new.id and p.id = e.policy_id and new.amount_paid > 0;
  if not found then
    perform public.note_commission(new);
  end if;
  return null;
end
$$;

create or replace trigger keep_commission
  after insert on public.payments
  for each row when (new.status = 'paid')
  execute function public.keep_commission();

-- Its name puts it after keep_payment_history (005), which writes down the commission
-- before it changes here.
create or replace trigger keep_up_commission
  after update of status, amount_paid, paid_on, due_date on public.payments
  for each row when (new.status = 'paid' or old.status = 'paid')
  execute function public.keep_commission();

-- Notes what is missing for premiums that were paid since a day, for example after a
-- rate was entered late. With p_replace, also those that are there already get the
-- rate of today, for example after a rate was entered wrongly. Answers with how many.
create or replace function public.apply_commission_rates(
  p_since date, p_replace boolean default false, p_policy_id uuid default null
) returns integer
language plpgsql
set search_path = ''
as $$
declare
  paid public.payments;
  terms record;
  noted integer := 0;
begin
  for paid in
    select a.* from public.payments a
    where a.owner_id = (select auth.uid()) and a.status = 'paid' and a.paid_on >= p_since
      and (p_policy_id is null or a.policy_id = p_policy_id)
      and (p_replace or not exists (select 1 from public.commission_expected e where e.payment_id = a.id))
    order by a.id
    for update
  loop
    if p_replace then
      -- What cannot be worked out again stays as it is.
      select * into terms from public.commission_terms(paid.policy_id, coalesce(paid.due_date, paid.paid_on));
      continue when terms.missing is not null;
      delete from public.commission_expected e where e.payment_id = paid.id;
    end if;
    if public.note_commission(paid, p_replace) then
      noted := noted + 1;
    end if;
  end loop;
  return noted;
end
$$;

-- When the insurer or the type of a policy was wrong, so was its commission. Another
-- start date, or another policy before this one, can move premiums from the first year
-- to the renewal years or back. A start date that was missing completes what could not
-- be worked out.
create or replace function public.follow_policy_commission() returns trigger
language plpgsql
set search_path = ''
as $$
declare
  paid public.payments;
begin
  if new.insurer_id is distinct from old.insurer_id or new.insurance_type_id is distinct from old.insurance_type_id then
    delete from public.commission_expected e where e.policy_id = new.id;
  else
    update public.commission_expected e set is_first_year = f.is_first_year
    from public.payments a
    cross join lateral (select public.is_first_year(new, coalesce(a.due_date, a.paid_on)) as is_first_year) f
    where e.policy_id = new.id and a.id = e.payment_id and f.is_first_year <> e.is_first_year;
  end if;
  for paid in
    select a.* from public.payments a
    where a.policy_id = new.id and a.status = 'paid'
      and not exists (select 1 from public.commission_expected e where e.payment_id = a.id)
  loop
    perform public.note_commission(paid);
  end loop;
  return null;
end
$$;

-- Not when the database takes a link away because the earlier policy was deleted: this
-- one is a renewal all the same.
create or replace trigger follow_policy_commission
  after update of insurer_id, insurance_type_id, starts_on, signed_on, renews_policy_id on public.policies
  for each row when (
    pg_trigger_depth() = 0
    and (new.insurer_id, new.insurance_type_id, new.starts_on, new.signed_on, new.renews_policy_id)
      is distinct from (old.insurer_id, old.insurance_type_id, old.starts_on, old.signed_on, old.renews_policy_id)
  )
  execute function public.follow_policy_commission();

-- Which commissions change when a policy is saved like this. As in preview_instalments,
-- it really saves it, looks, and takes everything back. p_policy holds the id and the
-- details that change. Null in "before" or "after" means that none is noted.
create or replace function public.preview_commission(p_policy jsonb) returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  p public.policies;
  noted jsonb;
  result jsonb;
begin
  begin
    select * into p from public.policies o where o.id = (p_policy ->> 'id')::uuid for update;
    if not found then
      return '[]';
    end if;
    select coalesce(jsonb_object_agg(e.payment_id, to_jsonb(e)), '{}') into noted
      from public.commission_expected e where e.policy_id = p.id;

    p := jsonb_populate_record(p, p_policy - array['id', 'owner_id']);
    update public.policies o set
      insurer_id = p.insurer_id, insurance_type_id = p.insurance_type_id, starts_on = p.starts_on, signed_on = p.signed_on,
      expires_on = p.expires_on, renews_policy_id = p.renews_policy_id
    where o.id = p.id;

    select coalesce(jsonb_agg(jsonb_build_object(
      'payment_id', a.id, 'due_date', a.due_date, 'paid_on', a.paid_on, 'amount_paid', a.amount_paid,
      'before', c.before, 'after', c.after
    ) order by a.paid_on, a.id), '[]') into result
    from public.payments a
    left join public.commission_expected e on e.payment_id = a.id
    cross join lateral (select noted -> a.id::text as was) n
    cross join lateral (
      select
        case when n.was is not null then jsonb_build_object('rate', n.was -> 'rate', 'is_first_year', n.was -> 'is_first_year', 'amount', n.was -> 'amount') end as before,
        case when e.payment_id is not null then jsonb_build_object('rate', e.rate, 'is_first_year', e.is_first_year, 'amount', e.amount) end as after
    ) c
    where a.policy_id = p.id and c.before is distinct from c.after;
    raise exception using errcode = 'PD001';
  exception when sqlstate 'PD001' then
    return result;
  end;
end
$$;

-- =========================================================================
-- 3. Comparing
-- =========================================================================

-- Per insurer and month. A month without anything is left out.
create or replace function public.commission_summary(p_from date, p_until date)
returns table (
  insurer_id uuid, insurer_name text, month date,
  premiums bigint, expected numeric, received numeric, tds numeric, difference numeric
)
language sql stable
set search_path = ''
as $$
  select i.id, i.name, x.month, sum(x.premiums)::bigint, sum(x.expected), sum(x.received), sum(x.tds), sum(x.received) - sum(x.expected)
  from (
    select e.insurer_id, date_trunc('month', e.earned_on)::date as month, 1 as premiums, e.amount as expected, 0 as received, 0 as tds
    from public.commission_expected e
    where e.owner_id = (select auth.uid()) and e.earned_on between p_from and p_until
    union all
    select r.insurer_id, r.for_month, 0, 0, r.amount, r.tds
    from public.commission_received r
    where r.owner_id = (select auth.uid()) and r.for_month between p_from and p_until
  ) x
  join public.insurers i on i.id = x.insurer_id
  group by i.id, i.name, x.month
  order by x.month desc, i.name, i.id
$$;

-- Paid premiums whose commission is not known, and why: "insurer" or "rate" is
-- missing, or "start", when the first year has another rate and the policy has no start date.
-- Keep the upgraded definition when this file is applied again on its own.
do $upgrade$
begin
if to_regprocedure('public.company_for(text)') is null then
create or replace function public.commission_gaps(p_from date, p_until date)
returns table (
  payment_id uuid, policy_id uuid, policy_number text, client_id uuid, client_name text,
  insurance_type text, insurer_name text, paid_on date, amount_paid numeric, missing text
)
language sql stable
set search_path = ''
as $$
  select a.id, p.id, p.policy_number, c.id, c.name, t.name, i.name, a.paid_on, a.amount_paid,
    -- "outdated": everything is known by now, and apply_commission_rates() will note it.
    coalesce(k.missing, 'outdated')
  from public.payments a
  join public.policies p on p.id = a.policy_id
  join public.clients c on c.id = p.client_id
  join public.insurance_types t on t.id = p.insurance_type_id
  left join public.insurers i on i.id = p.insurer_id
  cross join lateral public.commission_terms(p.id, coalesce(a.due_date, a.paid_on)) k
  where a.owner_id = (select auth.uid()) and a.status = 'paid' and a.paid_on between p_from and p_until
    and not exists (select 1 from public.commission_expected e where e.payment_id = a.id)
  order by a.paid_on desc, a.id
$$;
end if;
end
$upgrade$;

-- =========================================================================
-- 4. Access rules, as in 002
-- =========================================================================
do $$
declare
  t text;
begin
  foreach t in array array['insurers', 'commission_rates', 'commission_expected', 'commission_received'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists "Agents use only their own %s" on public.%I', replace(t, '_', ' '), t);
    execute format(
      'create policy "Agents use only their own %s" on public.%I for all to authenticated
         using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()))',
      replace(t, '_', ' '), t
    );
    execute format('revoke all on table public.%I from public, anon, authenticated', t);
    execute format('grant select, insert, update, delete on table public.%I to authenticated', t);
  end loop;
end
$$;

revoke all on function
  public.is_first_year(public.policies, date),
  public.commission_terms(uuid, date),
  public.earlier_commission(public.payments),
  public.note_commission(public.payments, boolean),
  public.keep_commission(),
  public.follow_policy_commission(),
  public.preview_commission(jsonb),
  public.apply_commission_rates(date, boolean, uuid),
  public.commission_summary(date, date),
  public.commission_gaps(date, date)
  from public, anon, authenticated;

grant execute on function
  public.is_first_year(public.policies, date),
  public.commission_terms(uuid, date),
  public.earlier_commission(public.payments),
  public.note_commission(public.payments, boolean),
  public.preview_commission(jsonb),
  public.apply_commission_rates(date, boolean, uuid),
  public.commission_summary(date, date),
  public.commission_gaps(date, date)
  to authenticated;

commit;
