-- PolicyDesk: searching
--
-- Run this after 008. It is safe to run more than once, and it either finishes
-- completely or changes nothing.
--
-- After this file, one search looks through names, phone numbers, email addresses,
-- policy numbers and the new vehicle numbers, whatever the spaces, signs and
-- capital letters are.

begin;

-- All of them at once and always in this order, so that this file cannot stand in
-- the way of another one that waits for the rest.
lock table public.clients, public.policies in access exclusive mode;

alter table public.policies add column if not exists vehicle_number text;

-- What is compared: small letters without spaces and signs. The signs are written
-- out, because what counts as one otherwise depends on the settings of the server.
create or replace function public.search_key(p_text text) returns text
language sql immutable
set search_path = ''
as $$
  select translate(
    lower(normalize(coalesce(p_text, ''), NFKC)),
    E' \t\r\n\u00a0\u200b\u200c\u200d!"#$%&''()*+,-./:;<=>?@[\\]^_`{|}~–—‘’“”।',
    ''
  )
$$;

-- Kept up to date by the database. A space stands between the details, so that
-- nothing is found across two of them. The start of a very long text is enough,
-- and always fits into the index.
alter table public.clients add column if not exists search_text text generated always as (
  left(
    public.search_key(name) || ' ' || public.search_key(phone) || ' ' || public.search_key(public.whatsapp_number(phone))
      || ' ' || public.search_key(email),
    600
  )
) stored;

alter table public.policies add column if not exists search_text text generated always as (
  left(public.search_key(policy_number) || ' ' || public.search_key(vehicle_number), 600)
) stored;

-- The access rules let the database use an index only for conditions that cannot
-- give anything away, and a search inside a text is not one. So the owner comes
-- first, and the text to search is read from the index as well. Only the agent's own
-- entries are looked at, however many agents there are.
create index if not exists idx_clients_search  on public.clients (owner_id, search_text, id);
create index if not exists idx_policies_search on public.policies (owner_id, search_text, client_id);

-- Clients that fit, with the policies that fit. First whatever contains the whole
-- search, so that "KA 01 AB 1234" finds this number only. When nothing does, every
-- word has to be somewhere, so that "Rao Asha" finds Asha Rao.
-- Keep the upgraded definition when this file is applied again on its own.
do $upgrade$
begin
if to_regprocedure('public.search_payments(text,text,date,uuid)') is null then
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
    select c.id from public.clients c where c.owner_id = agent and strpos(c.search_text, whole) > 0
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
        select c.id, c.search_text || ' ' || coalesce(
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
    order by strpos(c.search_text, whole) = 1 desc, lower(c.name), c.id
    limit least(greatest(p_limit, 1), 100);
end
$$;
end if;
end
$upgrade$;

revoke all on function public.search_key(text), public.search_clients(text, integer) from public, anon, authenticated;
grant execute on function public.search_key(text), public.search_clients(text, integer) to authenticated;

commit;
