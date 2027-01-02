-- PolicyDesk: service types and payments through expiry

begin;

-- Null preserves every policy entered under the earlier first-instalment rules.
alter table public.policies add column if not exists billing_mode text
  check (billing_mode in ('expiry', 'once'));

-- Tickets and the like. Policies of these types have one payment, on the service date.
alter table public.insurance_types drop constraint if exists insurance_types_category_check;
alter table public.insurance_types add constraint insurance_types_category_check
  check (category in ('life', 'health', 'motor', 'other', 'service'));

-- Filter before paging, including on the phone. Pass the last seen payment to continue a list.
create or replace function public.search_payments(p_query text, p_view text, p_after date default null, p_id uuid default null)
returns table (id uuid, policy_id uuid, amount_due numeric, amount_paid numeric, paid_on date,
  due_date date, status text, created_at timestamptz, policies jsonb)
language sql stable
set search_path = ''
as $$
  select a.id, a.policy_id, a.amount_due, a.amount_paid, a.paid_on, a.due_date, a.status::text, a.created_at,
    jsonb_build_object('id', p.id, 'policy_number', p.policy_number, 'billing_mode', p.billing_mode, 'insurance_types', jsonb_build_object('name', t.name),
      'insurers', jsonb_build_object('name', i.name),
      'clients', jsonb_build_object('id', c.id, 'name', c.name, 'customer_id', c.customer_id, 'phone', c.phone))
  from public.payments a
  join public.policies p on p.id = a.policy_id
  join public.clients c on c.id = p.client_id
  join public.insurance_types t on t.id = p.insurance_type_id
  left join public.insurers i on i.id = p.insurer_id
  cross join lateral (select case when p_view = 'paid' then a.paid_on else a.due_date end as day) d
  where a.owner_id = (select auth.uid())
    and case p_view when 'paid' then a.status = 'paid' when 'unpaid' then a.status = 'pending'
      when 'overdue' then a.status = 'pending' and a.due_date < public.india_today() else false end
    and strpos(c.search_text || ' ' || public.search_key(c.customer_id) || ' ' || p.search_text
      || ' ' || public.search_key(i.name) || ' ' || public.search_key(t.name), public.search_key(p_query)) > 0
    and (p_id is null or (d.day is not distinct from p_after and a.id > p_id)
      or (p_after is not null and (d.day is null or case when p_view = 'paid' then d.day < p_after else d.day > p_after end)))
  order by case when p_view = 'paid' then d.day end desc nulls last, d.day nulls last, a.id
$$;

revoke all on function public.search_payments(text, text, date, uuid) from public, anon, authenticated;
grant execute on function public.search_payments(text, text, date, uuid) to authenticated;

-- Resolve a typed name under the current agent's access rules, including simultaneous saves.
create or replace function public.company_for(p_name text) returns uuid
language plpgsql
set search_path = ''
as $$
declare
  company uuid;
begin
  if nullif(btrim(p_name), '') is null then return null; end if;
  insert into public.insurers(name) values (btrim(p_name)) on conflict do nothing returning id into company;
  if company is null then
    select id into strict company from public.insurers where owner_id = auth.uid() and public.search_key(name) = public.search_key(p_name);
  end if;
  return company;
end
$$;

-- The four shortcuts don't create rows until the first time they are used.
create or replace function public.service_type_for(p_name text) returns uuid
language plpgsql
set search_path = ''
as $$
declare
  service uuid;
begin
  if p_name is null or p_name not in ('Train ticket', 'Darshan ticket', 'Visa', 'Passport') then
    raise exception 'Unknown service';
  end if;
  perform pg_advisory_xact_lock(hashtext(auth.uid()::text), hashtext(p_name));
  select id into service from public.insurance_types
    where owner_id = auth.uid() and lower(btrim(name)) = lower(p_name) order by id limit 1;
  if service is null then
    insert into public.insurance_types(name, category) values (p_name, 'service') returning id into service;
  end if;
  return service;
end
$$;

revoke all on function public.company_for(text), public.service_type_for(text) from public, anon, authenticated;
grant execute on function public.company_for(text), public.service_type_for(text) to authenticated;

-- Enter the whole term now, including its last day. The original schedule is still
-- used for older policies. For very long terms keep at most five years ahead.
create or replace function public.instalments_until(p_policy public.policies) returns date
language sql stable
set search_path = ''
as $$
  select case p_policy.billing_mode
    when 'once' then p_policy.due_date
    when 'expiry' then least(p_policy.expires_on, p_policy.last_premium_on,
      (greatest(public.india_today(), p_policy.due_date) + interval '5 years')::date)
    else least(public.india_today() + 60, p_policy.expires_on - 1, p_policy.last_premium_on)
  end
$$;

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
  single_charge constant boolean := tg_op = 'UPDATE' and (
    (new.billing_mode = 'once' and old.billing_mode = 'once')
    or (new.billing_mode = 'expiry' and old.billing_mode = 'expiry'
      and new.due_date = new.expires_on and old.due_date = old.expires_on)
  );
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
  elsif has_new_date or day_of_month is null or new.starts_on is distinct from old.starts_on
    or (new.billing_mode = 'expiry' and new.expires_on is distinct from old.expires_on) then
    -- 28 February in a policy that began on a 31st means the end of each month.
    day_of_month := extract(day from new.due_date);
    if new.billing_mode = 'expiry' then
      day_of_month := extract(day from new.expires_on);
    elsif extract(day from new.due_date + 1) = 1 and extract(day from new.starts_on) > day_of_month then
      day_of_month := extract(day from new.starts_on);
    end if;
  end if;

  if tg_op = 'UPDATE' then
    -- Correct an open single charge in place, even when the default service date was today.
    if single_charge and is_on then
      update public.payments a set due_date = new.due_date, instalment_on = new.due_date,
        amount_due = case when a.amount_due = old.premium_amount then new.premium_amount else a.amount_due end
      where a.policy_id = new.id and a.instalment_on = old.due_date and a.due_date = old.due_date
        and a.status = 'pending' and coalesce(a.amount_paid, 0) = 0
        and (has_new_date or new.premium_amount is distinct from old.premium_amount);
    end if;
    -- Only what is still to come and not paid, not even in part.
    with removed as (
      delete from public.payments a
      where a.policy_id = new.id and a.instalment_on is not null
        and a.status = 'pending' and coalesce(a.amount_paid, 0) = 0
        and a.due_date > public.india_today() and a.instalment_on > public.india_today()
        and (
          not is_on or (has_new_date and single_charge is not true)
          or new.frequency is distinct from old.frequency
          or (day_of_month is distinct from old.due_day and single_charge is not true)
          or a.instalment_on > new.expires_on
          or (new.billing_mode is null and a.instalment_on = new.expires_on)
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
      if new.billing_mode = 'expiry' then
        -- Corrected dates must not ask twice for the same time. Dates that moved on by a
        -- whole term are a renewal, and do need their own payment.
        start_from := greatest(new.due_date, (latest + make_interval(
          months => coalesce(public.months_between_instalments(new.frequency), 12)) - interval '10 days')::date);
      elsif single_charge and latest is not null then
        -- A receipt already exists. Moving the service cannot create a second charge.
        start_from := new.due_date + 1;
      elsif new.due_date <= latest then
        start_from := latest + coalesce(make_interval(months => public.months_between_instalments(new.frequency)) - interval '10 days', '1 day');
      end if;
    elsif new.billing_mode is null and new.frequency is distinct from old.frequency and start_from > new.due_date then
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
        client_id, insurance_type_id, premium_amount, frequency, due_date, starts_on, expires_on, last_premium_on, status, auto_instalments, billing_mode
      ) values (
        p.client_id, p.insurance_type_id, p.premium_amount, p.frequency, p.due_date, p.starts_on, p.expires_on, p.last_premium_on,
        coalesce(p.status, 'active'), coalesce(p.auto_instalments, false), p.billing_mode
      ) returning * into p;
    else
      p := jsonb_populate_record(p, p_policy - array['id', 'owner_id']);
      update public.policies o set
        premium_amount = p.premium_amount, frequency = p.frequency, due_date = p.due_date, starts_on = p.starts_on,
        expires_on = p.expires_on, last_premium_on = p.last_premium_on, status = p.status, auto_instalments = p.auto_instalments, billing_mode = p.billing_mode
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
        where d.day < coalesce(p.expires_on + case when p.billing_mode = 'expiry' then 1 else 0 end, 'infinity') and d.day <= coalesce(p.last_premium_on, 'infinity')
      ) end
    );
    raise exception using errcode = 'PD001';
  exception when sqlstate 'PD001' then
    return result;
  end;
end
$$;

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
  if p.billing_mode = 'once' then
    missing := 'service';
    return;
  end if;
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
  where p.billing_mode is distinct from 'once' and a.owner_id = (select auth.uid()) and a.status = 'paid' and a.paid_on between p_from and p_until
    and not exists (select 1 from public.commission_expected e where e.payment_id = a.id)
  order by a.paid_on desc, a.id
$$;

commit;
