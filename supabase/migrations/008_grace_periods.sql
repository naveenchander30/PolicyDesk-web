-- PolicyDesk: what kind of insurance a type is
--
-- Run this after 007. It is safe to run more than once, and it either finishes
-- completely or changes nothing.
--
-- How long a premium can be paid late depends on the kind of insurance. Agents name
-- their types as they like, so the kind is a detail of its own.

begin;

-- All of them at once and always in this order, so that this file cannot stand in
-- the way of another one that waits for the rest.
lock table public.insurance_types, public.policies in access exclusive mode;

alter table public.insurance_types add column if not exists category text;
alter table public.insurance_types drop constraint if exists insurance_types_category_check;
alter table public.insurance_types add constraint insurance_types_category_check
  -- 'service' comes with 017. It is here so that this file can be applied again.
  check (category in ('life', 'health', 'motor', 'other', 'service'));

-- Days after the due date. Empty means the usual rule for the kind and the frequency.
alter table public.policies add column if not exists grace_days smallint;
alter table public.policies drop constraint if exists policies_grace_days_check;
alter table public.policies add constraint policies_grace_days_check check (grace_days between 0 and 365);

-- Only names that leave no doubt. For any other name the agent chooses.
create or replace function public.category_of(p_name text) returns text
language sql immutable
set search_path = ''
as $$
  select case
    when k.name in ('life', 'term', 'termlife', 'termplan', 'endowment', 'ulip', 'wholelife', 'moneyback', 'जीवन') then 'life'
    when k.name in ('health', 'mediclaim', 'medical', 'familyfloater', 'criticalillness', 'healthcare', 'स्वास्थ्य') then 'health'
    when k.name in (
      'motor', 'vehicle', 'car', 'privatecar', 'bike', 'twowheeler', '2wheeler', 'scooter', 'motorcycle', 'fourwheeler', '4wheeler',
      'commercialvehicle', 'auto', 'taxi', 'truck', 'tractor', 'मोटर', 'वाहन'
    ) then 'motor'
    when k.name in ('travel', 'fire', 'home', 'house', 'shop', 'marine', 'business', 'burglary') then 'other'
  end
  from (
    select regexp_replace(regexp_replace(lower(p_name), '[[:space:][:punct:]]', '', 'g'), '(insurance|policy)+$', '') as name
  ) k
$$;

create or replace function public.fill_in_category() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    new.category := coalesce(new.category, public.category_of(new.name));
  elsif new.category is not distinct from old.category and old.category is not distinct from public.category_of(old.name) then
    -- The kind came from the old name. One that the agent chose stays.
    new.category := public.category_of(new.name);
  end if;
  return new;
end
$$;

create or replace trigger fill_in_category
  before insert or update of name on public.insurance_types
  for each row execute function public.fill_in_category();

update public.insurance_types set category = public.category_of(name)
where category is null and public.category_of(name) is not null;

revoke all on function public.category_of(text), public.fill_in_category() from public, anon, authenticated;
grant execute on function public.category_of(text) to authenticated;

commit;
