-- PolicyDesk: customer IDs and payment search

begin;

-- An agent's own reference. Keep letters, punctuation and leading zeros.
alter table public.clients add column if not exists customer_id text
  check (customer_id = btrim(customer_id) and length(customer_id) between 1 and 80);
create unique index if not exists idx_clients_customer_id on public.clients (owner_id, lower(customer_id));

create or replace function public.search_clients(p_query text, p_limit integer default 20)
returns table (id uuid, name text, phone text, email text, policies jsonb, total bigint)
language plpgsql stable
set search_path = ''
as $$
#variable_conflict use_column
declare
  agent constant uuid := auth.uid();
  whole constant text := public.search_key(p_query);
  number constant text := public.whatsapp_number(p_query);
  words text[];
  found_ids uuid[];
begin
  if whole = '' then
    return;
  end if;

  select array_agg(distinct f.id) into found_ids from (
    select c.id from public.clients c where c.owner_id = agent and (strpos(c.search_text, whole) > 0 or strpos(public.search_key(c.customer_id), whole) > 0)
    union all
    select c.id from public.clients c where c.owner_id = agent and c.whatsapp_phone = number
    union all
    select p.client_id from public.policies p where p.owner_id = agent and strpos(p.search_text, whole) > 0
  ) f;

  if found_ids is null then
    select array_agg(w.word) into words from (
      select distinct public.search_key(part) as word from regexp_split_to_table(left(p_query, 200), '\s+') part
    ) w where w.word <> '';
    if cardinality(words) > 1 then
      select array_agg(a.id) into found_ids from (
        select c.id, public.search_key(c.customer_id) || ' ' || c.search_text || ' ' || coalesce(
          (select string_agg(p.search_text, ' ') from public.policies p where p.owner_id = agent and p.client_id = c.id), ''
        ) as everything
        from public.clients c where c.owner_id = agent
      ) a
      where not exists (select 1 from unnest(words) word where strpos(a.everything, word) = 0);
    end if;
  end if;

  return query
    select c.id, c.name, c.phone, c.email,
      (
        select coalesce(jsonb_agg(jsonb_build_object(
          'id', p.id, 'policy_number', p.policy_number, 'vehicle_number', p.vehicle_number, 'insurance_type', t.name
        ) order by p.policy_number, p.id), '[]')
        from public.policies p join public.insurance_types t on t.id = p.insurance_type_id
        where p.client_id = c.id and p.owner_id = agent
          and (strpos(p.search_text, whole) > 0 or exists (select 1 from unnest(words) word where strpos(p.search_text, word) > 0))
      ),
      count(*) over ()
    from public.clients c
    where c.owner_id = agent and c.id = any (found_ids)
    -- Names that begin like the search come first.
    order by public.search_key(c.customer_id) = whole desc, strpos(c.search_text, whole) = 1 desc, lower(c.name), c.id
    limit least(greatest(p_limit, 1), 100);
end
$$;

-- Filter before paging, including on the phone. Pass the last seen payment to continue a list.
create or replace function public.search_payments(p_query text, p_view text, p_after date default null, p_id uuid default null)
returns table (id uuid, policy_id uuid, amount_due numeric, amount_paid numeric, paid_on date,
  due_date date, status text, created_at timestamptz, policies jsonb)
language sql stable
set search_path = ''
as $$
  select a.id, a.policy_id, a.amount_due, a.amount_paid, a.paid_on, a.due_date, a.status::text, a.created_at,
    jsonb_build_object('id', p.id, 'policy_number', p.policy_number, 'insurance_types', jsonb_build_object('name', t.name),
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

commit;
