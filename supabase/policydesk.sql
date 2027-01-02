-- PolicyDesk: the whole database in one file. Made from supabase/migrations by "npm run one-file", so change those.
--
-- Paste all of it into Supabase > SQL Editor and press Run. Either everything is saved or nothing.
-- It brings an older PolicyDesk up to date as well, keeps its records, and does no harm when it runs again.
-- The table it shows at the end must say PROTECTED in every line, and SEALED for channel_secrets.
--
-- If there are records already and several accounts, add this line above everything else, with the right email:
--
--   set policydesk.owner_email = 'agent@example.com';

begin;

-- ==================== 001: initial schema ====================
-- PolicyDesk Initial Schema
-- Creates all core tables for client management, policy tracking,
-- payment tracking, and future reminder logging.

-- Enable UUID extension
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- =========================================================================
-- clients
-- Stores one customer/insured person.
-- =========================================================================
CREATE TABLE IF NOT EXISTS clients (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  name TEXT NOT NULL,
  phone TEXT NOT NULL,
  email TEXT,
  notes TEXT,
  created_at TIMESTAMPTZ DEFAULT now()
);

-- =========================================================================
-- insurance_types
-- Stores agent-defined policy categories (e.g., Vehicle, Life, Health).
-- =========================================================================
CREATE TABLE IF NOT EXISTS insurance_types (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  name TEXT NOT NULL,
  created_at TIMESTAMPTZ DEFAULT now()
);

-- =========================================================================
-- policies
-- Stores one insurance policy owned by one client.
-- =========================================================================
CREATE TABLE IF NOT EXISTS policies (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  client_id UUID NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  insurance_type_id UUID NOT NULL REFERENCES insurance_types(id),
  policy_number TEXT,
  signed_on DATE,
  expires_on DATE,
  premium_amount DECIMAL(10,2),
  due_date DATE,
  frequency TEXT CHECK (frequency IN ('monthly', 'quarterly', 'yearly')),
  status TEXT DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  created_at TIMESTAMPTZ DEFAULT now()
);

-- =========================================================================
-- payments
-- Stores payment tracking entries for each policy premium.
-- =========================================================================
CREATE TABLE IF NOT EXISTS payments (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  policy_id UUID NOT NULL REFERENCES policies(id) ON DELETE CASCADE,
  amount_due DECIMAL(10,2),
  amount_paid DECIMAL(10,2) DEFAULT 0,
  paid_on DATE,
  due_date DATE,
  status TEXT DEFAULT 'pending' CHECK (status IN ('paid', 'pending', 'overdue')),
  created_at TIMESTAMPTZ DEFAULT now()
);

-- =========================================================================
-- reminder_logs (Phase 3)
-- Logs every WhatsApp reminder sent for a payment.
-- =========================================================================
CREATE TABLE IF NOT EXISTS reminder_logs (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  payment_id UUID NOT NULL REFERENCES payments(id) ON DELETE CASCADE,
  destination_phone TEXT,
  template_name TEXT,
  status TEXT,
  provider_message_id TEXT,
  provider_response TEXT,
  sent_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT now()
);

-- =========================================================================
-- Indexes for common query patterns
-- =========================================================================
CREATE INDEX IF NOT EXISTS idx_clients_created ON clients(created_at);
CREATE INDEX IF NOT EXISTS idx_policies_client ON policies(client_id);
CREATE INDEX IF NOT EXISTS idx_policies_type ON policies(insurance_type_id);
CREATE INDEX IF NOT EXISTS idx_payments_policy ON payments(policy_id);
CREATE INDEX IF NOT EXISTS idx_payments_status ON payments(status);
CREATE INDEX IF NOT EXISTS idx_payments_due_date ON payments(due_date);
CREATE INDEX IF NOT EXISTS idx_reminder_logs_payment ON reminder_logs(payment_id);

-- ==================== 002: each agent can reach only their own records ====================
-- PolicyDesk: each agent can reach only their own records
--
-- The first migration created the tables without any access rules. On projects
-- where Supabase exposes new tables automatically, anyone holding the public key
-- could read, change and delete every client. That key is not a secret: it ships
-- inside the web page and the phone app.
--
-- After this file:
--   * every row belongs to the agent who created it (owner_id)
--   * an agent can only see, add, change or delete their own rows
--   * nobody can reach these tables without signing in
--
-- The apps do not send owner_id. The database fills it in from the signed-in user.
--
-- This file is safe to run more than once. It runs as one transaction, so it
-- either finishes completely or changes nothing.
--
-- IF YOU ALREADY HAVE RECORDS
--   With one user account, that account becomes the owner of every existing row.
--   With several accounts it stops, because it cannot know whose the rows are.
--   Add this line above everything else, with the right email, and run it again:
--
--     set policydesk.owner_email = 'agent@example.com';



-- =========================================================================
-- 1. Give every row an owner
--    An account that still owns records cannot be deleted, so removing a login
--    can never silently erase a client book.
-- =========================================================================
alter table public.clients         add column if not exists owner_id uuid references auth.users (id);
alter table public.insurance_types add column if not exists owner_id uuid references auth.users (id);
alter table public.policies        add column if not exists owner_id uuid references auth.users (id);
alter table public.payments        add column if not exists owner_id uuid references auth.users (id);
alter table public.reminder_logs   add column if not exists owner_id uuid references auth.users (id);

do $$
declare
  owner_email text := nullif(trim(current_setting('policydesk.owner_email', true)), '');
  ownerless   bigint;
  accounts    bigint;
  new_owner   uuid;
begin
  select (select count(*) from public.clients         where owner_id is null)
       + (select count(*) from public.insurance_types where owner_id is null)
       + (select count(*) from public.policies        where owner_id is null)
       + (select count(*) from public.payments        where owner_id is null)
       + (select count(*) from public.reminder_logs   where owner_id is null)
    into ownerless;

  if ownerless = 0 then
    return;
  end if;

  if owner_email is not null then
    select id into new_owner from auth.users where lower(email) = lower(owner_email);

    if new_owner is null then
      raise exception 'No user account has the email "%". Nothing was changed.', owner_email
        using hint = 'Check the spelling in Authentication > Users.';
    end if;
  else
    select count(*) into accounts from auth.users;

    if accounts <> 1 then
      raise exception 'There are % existing records and % user accounts, so their owner is unclear. Nothing was changed.',
        ownerless, accounts
        using hint = 'Add this line at the very top, with the right email, and run the file again: '
                  || 'set policydesk.owner_email = ''agent@example.com'';';
    end if;

    select id into new_owner from auth.users;
  end if;

  update public.clients         set owner_id = new_owner where owner_id is null;
  update public.insurance_types set owner_id = new_owner where owner_id is null;
  update public.policies        set owner_id = new_owner where owner_id is null;
  update public.payments        set owner_id = new_owner where owner_id is null;
  update public.reminder_logs   set owner_id = new_owner where owner_id is null;
end
$$;

alter table public.clients
  alter column owner_id set default auth.uid(),
  alter column owner_id set not null;
alter table public.insurance_types
  alter column owner_id set default auth.uid(),
  alter column owner_id set not null;
alter table public.policies
  alter column owner_id set default auth.uid(),
  alter column owner_id set not null;
alter table public.payments
  alter column owner_id set default auth.uid(),
  alter column owner_id set not null;
alter table public.reminder_logs
  alter column owner_id set default auth.uid(),
  alter column owner_id set not null;

-- =========================================================================
-- 2. A record can only point at records with the same owner
--    Foreign keys ignore access rules. With a key on the id alone, an agent
--    could attach a policy to another agent's client. The old keys are dropped
--    first: with two keys between the same tables, the API can no longer tell
--    which one to follow and queries such as clients(name) fail.
-- =========================================================================
do $$
declare
  old_key record;
begin
  for old_key in
    select conname, conrelid::regclass as table_name
    from pg_constraint
    where contype = 'f'
      -- Later migrations add other links between these tables, which stay.
      and exists (
        select 1 from pg_attribute a
        where a.attrelid = conrelid and a.attnum = any (conkey)
          and a.attname in ('client_id', 'insurance_type_id', 'policy_id', 'payment_id')
      )
      and conrelid in (
        'public.policies'::regclass,
        'public.payments'::regclass,
        'public.reminder_logs'::regclass
      )
      and confrelid in (
        'public.clients'::regclass,
        'public.insurance_types'::regclass,
        'public.policies'::regclass,
        'public.payments'::regclass
      )
  loop
    execute format('alter table %s drop constraint %I', old_key.table_name, old_key.conname);
  end loop;
end
$$;

create unique index if not exists clients_id_owner_key         on public.clients (id, owner_id);
create unique index if not exists insurance_types_id_owner_key on public.insurance_types (id, owner_id);
create unique index if not exists policies_id_owner_key        on public.policies (id, owner_id);
create unique index if not exists payments_id_owner_key        on public.payments (id, owner_id);

alter table public.policies
  add constraint policies_client_id_fkey
    foreign key (client_id, owner_id) references public.clients (id, owner_id) on delete cascade,
  add constraint policies_insurance_type_id_fkey
    foreign key (insurance_type_id, owner_id) references public.insurance_types (id, owner_id);

alter table public.payments
  add constraint payments_policy_id_fkey
    foreign key (policy_id, owner_id) references public.policies (id, owner_id) on delete cascade;

alter table public.reminder_logs
  add constraint reminder_logs_payment_id_fkey
    foreign key (payment_id, owner_id) references public.payments (id, owner_id) on delete cascade;

-- The access rules below filter every query by owner.
create index if not exists idx_clients_owner         on public.clients (owner_id);
create index if not exists idx_insurance_types_owner on public.insurance_types (owner_id);
create index if not exists idx_policies_owner        on public.policies (owner_id);
create index if not exists idx_payments_owner_due    on public.payments (owner_id, due_date);
create index if not exists idx_reminder_logs_owner   on public.reminder_logs (owner_id);

-- =========================================================================
-- 3. Access rules
--    Postgres allows a row if any one rule allows it, so a single loose rule
--    left over from earlier would undo the rest. Older rules on these five
--    tables are therefore removed first.
-- =========================================================================
do $$
declare
  old_rule record;
begin
  for old_rule in
    select policyname, tablename
    from pg_policies
    where schemaname = 'public'
      and tablename in ('clients', 'insurance_types', 'policies', 'payments', 'reminder_logs')
  loop
    execute format('drop policy %I on public.%I', old_rule.policyname, old_rule.tablename);
  end loop;
end
$$;

alter table public.clients         enable row level security;
alter table public.insurance_types enable row level security;
alter table public.policies        enable row level security;
alter table public.payments        enable row level security;
alter table public.reminder_logs   enable row level security;

create policy "Agents use only their own clients" on public.clients
  for all to authenticated
  using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid()));

create policy "Agents use only their own insurance types" on public.insurance_types
  for all to authenticated
  using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid()));

create policy "Agents use only their own policies" on public.policies
  for all to authenticated
  using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid()));

create policy "Agents use only their own payments" on public.payments
  for all to authenticated
  using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid()));

create policy "Agents use only their own reminder logs" on public.reminder_logs
  for all to authenticated
  using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid()));

-- =========================================================================
-- 4. Who may use the tables at all
--    Newer Supabase projects grant nothing by default, so signed-in agents need
--    this. Older ones grant everything to everyone, so take that back first.
-- =========================================================================
revoke all on table
  public.clients, public.insurance_types, public.policies, public.payments, public.reminder_logs
  from public, anon, authenticated;

grant select, insert, update, delete on table
  public.clients, public.insurance_types, public.policies, public.payments, public.reminder_logs
  to authenticated;

-- ==================== 003: payment records that can be trusted ====================
-- PolicyDesk: payment records that can be trusted
--
-- Run this after 002. It is safe to run more than once, and it either finishes
-- completely or changes nothing.



-- =========================================================================
-- 1. Repair payments that were marked as paid without the amount
--    The phone app only changed the status, so the client still showed as owing
--    the full amount. The date is left empty because nobody recorded it.
-- =========================================================================
update public.payments
set amount_paid = amount_due
where status = 'paid'
  and coalesce(amount_paid, 0) = 0
  and amount_due > 0;

-- =========================================================================
-- 2. A payment is either pending or paid
--    "Overdue" used to be a third status that nothing ever set, so late payments
--    never showed up. The apps now work it out: not paid, and the due date has
--    passed.
-- =========================================================================
update public.payments
set status = 'pending'
where status is null or status = 'overdue';

alter table public.payments
  alter column status set default 'pending',
  alter column status set not null,
  drop constraint if exists payments_status_check;

alter table public.payments
  add constraint payments_status_check check (status in ('pending', 'paid'));

-- =========================================================================
-- 3. Refuse amounts and dates that cannot be right
--    Postgres also accepts "NaN" as an amount, which it counts as greater than
--    zero, and "infinity" as a date. Either one would break every total and list.
--    "not valid" means older rows are left as they are, while every new or
--    changed row is checked.
-- =========================================================================
alter table public.payments
  drop constraint if exists payments_amount_due_positive,
  drop constraint if exists payments_amount_paid_not_negative,
  drop constraint if exists payments_paid_has_amount_and_date,
  drop constraint if exists payments_dates_are_real;

-- 005 adds a mark for older rows that were deleted or corrected and came back as
-- they were. When this file runs again after it, these rows stay allowed.
do $$
declare
  or_older constant text := case when exists (
    select 1 from pg_attribute where attrelid = 'public.payments'::regclass and attname = 'is_from_before' and not attisdropped
  ) then 'is_from_before or ' else '' end;
begin
  execute format($add$
    alter table public.payments
      add constraint payments_amount_due_positive
        check (%1$s(amount_due > 0 and amount_due <> 'NaN')) not valid,
      add constraint payments_amount_paid_not_negative
        check (%1$s(amount_paid >= 0 and amount_paid <> 'NaN')) not valid,
      add constraint payments_paid_has_amount_and_date
        check (%1$s(status <> 'paid' or (coalesce(amount_paid, 0) > 0 and paid_on is not null))) not valid,
      add constraint payments_dates_are_real
        check (%1$s(isfinite(due_date) and isfinite(paid_on))) not valid
  $add$, or_older);
end
$$;

alter table public.policies
  drop constraint if exists policies_premium_positive,
  drop constraint if exists policies_dates_are_real;

alter table public.policies
  add constraint policies_premium_positive
    check (premium_amount > 0 and premium_amount <> 'NaN') not valid,
  add constraint policies_dates_are_real
    check (isfinite(signed_on) and isfinite(expires_on) and isfinite(due_date)) not valid;

-- ==================== 004: messages with clients ====================
-- PolicyDesk: messages with clients
--
-- Run this after 003. It is safe to run more than once, and it either finishes
-- completely or changes nothing. It needs Postgres 15 or newer, which every
-- current Supabase project has.
--
-- After this file:
--   * an agent can connect one WhatsApp Business number and talk to clients
--   * conversations, messages and permissions belong to one agent, like every
--     other record
--   * the access token and the app secret are stored encrypted, in a table that
--     nobody can read, not even the agent
--   * WhatsApp's deliveries, which arrive without a signed-in user, get in
--     through one function that only accepts data for one connection



-- =========================================================================
-- 1. Phone numbers that can be compared
--    Phone numbers are stored as typed. This gives "+919876543210" for each way
--    of writing it, and nothing for a text that is not clearly one number. It
--    has to agree with src/lib/phone.ts, which a test checks.
-- =========================================================================
create or replace function public.whatsapp_number(typed text) returns text
language sql immutable strict parallel safe
set search_path = ''
as $$
  select case
    when plain ~ '^((\+|00)?91)?0?[6-9][0-9]{9}$' then '+91' || right(plain, 10)
    when plain ~ '^\+91' then case when plain ~ '^\+91[1-9][0-9]{9}$' then plain end
    when plain ~ '^\+[1-9][0-9]{7,14}$' then plain
  end
  from (
    select regexp_replace(
      typed,
      '[\u0009-\u000d\u0020\u00a0\u1680\u2000-\u200f\u2028-\u202f\u205f-\u206f\u3000\ufeff\u00ad\u061c().\u2010-\u2015\ufe58\ufe63\uff0d-]',
      '', 'g'
    ) as plain
  ) as cleaned
$$;

-- Kept in a column of its own. With access rules on, Postgres looks a function's
-- result up in an index only for functions it knows to be harmless, and would
-- otherwise work out every client's number again for every conversation.
alter table public.clients add column if not exists
  whatsapp_phone text generated always as (public.whatsapp_number(phone)) stored;

create index if not exists idx_clients_whatsapp_phone on public.clients (owner_id, whatsapp_phone);

-- =========================================================================
-- 2. Tables
-- =========================================================================

-- The number an agent has connected. One per agent and channel.
create table if not exists public.channel_connections (
  id                   uuid primary key default gen_random_uuid(),
  owner_id             uuid not null default auth.uid() references auth.users (id),
  channel              text not null default 'whatsapp' check (channel in ('whatsapp')),
  -- For WhatsApp: the phone number ID and the WhatsApp Business account ID.
  external_id          text not null,
  account_id           text not null,
  -- Part of the address that WhatsApp delivers to. Long and random, so that
  -- nobody can guess it.
  webhook_id           text not null unique check (length(webhook_id) >= 32),
  display_name         text,
  display_address      text,
  quality              text,
  checked_at           timestamptz,
  webhook_confirmed_at timestamptz,
  last_event_at        timestamptz,
  problem              text,
  problem_at           timestamptz,
  created_at           timestamptz not null default now(),
  unique (owner_id, channel),
  unique (id, owner_id)
);

-- Nobody has access to this table. See the functions in part 5.
create table if not exists public.channel_secrets (
  connection_id   uuid primary key,
  owner_id        uuid not null references auth.users (id),
  server_key_hash bytea not null,
  access_token    text not null,
  app_secret      text not null,
  foreign key (connection_id, owner_id)
    references public.channel_connections (id, owner_id) on delete cascade
);

create table if not exists public.conversations (
  id               uuid primary key default gen_random_uuid(),
  owner_id         uuid not null default auth.uid() references auth.users (id),
  channel          text not null default 'whatsapp' check (channel in ('whatsapp')),
  -- A person who uses a WhatsApp username can hide the phone number. The user id
  -- is then all there is.
  contact_phone    text,
  contact_user_id  text,
  contact_name     text,
  -- Only set when the agent chose the client. Otherwise the number decides, see
  -- conversation_overview.
  client_id        uuid,
  last_message_at        timestamptz,
  last_message_text      text,
  last_message_direction text,
  last_inbound_at        timestamptz,
  -- Which connected number the client last wrote to. The 24 hours for a free
  -- reply count for that number only.
  last_inbound_to        text,
  last_outbound_at       timestamptz,
  unread_count     integer not null default 0,
  created_at       timestamptz not null default now(),
  -- When something changed that the list shows, and when something changed inside.
  updated_at          timestamptz not null default now(),
  messages_changed_at timestamptz not null default now(),
  check (contact_phone is not null or contact_user_id is not null),
  unique (owner_id, channel, contact_phone),
  unique (owner_id, channel, contact_user_id),
  unique (id, owner_id),
  constraint conversations_client_id_fkey foreign key (client_id, owner_id)
    references public.clients (id, owner_id) on delete set null (client_id)
);

create table if not exists public.messages (
  -- Chosen by the web app before sending, so that nothing is sent twice.
  id              uuid primary key default gen_random_uuid(),
  owner_id        uuid not null default auth.uid() references auth.users (id),
  conversation_id uuid not null,
  -- "note" is something WhatsApp says about the contact, such as a new number.
  direction       text not null check (direction in ('in', 'out', 'note')),
  -- own_whatsapp: written in the agent's own WhatsApp, outside PolicyDesk.
  sent_from       text not null default 'connection' check (sent_from in ('connection', 'own_whatsapp')),
  kind            text not null default 'text'
                    check (kind in ('text', 'template', 'image', 'audio', 'document', 'other')),
  body            text not null default '',
  template_name   text,
  -- opened:   the agent's own WhatsApp was opened, and nobody has said yet
  --           whether the message was sent
  -- reported: the agent said that it was sent
  -- pending:  recorded, about to be sent
  -- unsure:   WhatsApp never answered, so it may have arrived
  status          text not null check (status in (
                    'received', 'opened', 'reported', 'pending', 'unsure', 'sent', 'failed', 'delivered', 'read')),
  problem         text,
  external_id     text,
  media_id        text,
  media_type      text,
  media_name      text,
  file_saved      boolean not null default false,
  -- The last time the file could not be fetched, so that others get their turn.
  file_tried_at   timestamptz,
  -- A short message that may ask for no more messages. The agent has to say.
  may_mean_stop   boolean not null default false,
  sent_at         timestamptz not null default now(),
  created_at      timestamptz not null default now(),
  unique (owner_id, external_id),
  unique (id, owner_id),
  constraint messages_conversation_id_fkey foreign key (conversation_id, owner_id)
    references public.conversations (id, owner_id) on delete cascade
);

-- Every time a client allowed messages or asked for them to stop. The latest
-- entry counts. Entries are only added, so it stays clear how and when each
-- answer was given.
create table if not exists public.message_permissions (
  id              uuid primary key default gen_random_uuid(),
  owner_id        uuid not null default auth.uid() references auth.users (id),
  client_id       uuid,
  contact_phone   text,
  contact_user_id text,
  allowed         boolean not null,
  source          text not null check (source in ('client_message', 'in_person', 'phone_call', 'form', 'other')),
  note            text,
  recorded_at     timestamptz not null default now(),
  check (client_id is not null or contact_phone is not null or contact_user_id is not null),
  constraint message_permissions_client_id_fkey foreign key (client_id, owner_id)
    references public.clients (id, owner_id) on delete cascade
);

-- Connects a reminder to the message that carried it. The reminder stays when
-- the conversation is deleted, or the client would be reminded again too soon.
alter table public.reminder_logs add column if not exists message_id uuid;
alter table public.reminder_logs drop constraint if exists reminder_logs_message_id_fkey;
alter table public.reminder_logs add constraint reminder_logs_message_id_fkey
  foreign key (message_id, owner_id) references public.messages (id, owner_id) on delete set null (message_id);

create index if not exists idx_conversations_latest  on public.conversations (owner_id, last_message_at desc);
create index if not exists idx_conversations_updated on public.conversations (owner_id, updated_at desc);
create index if not exists idx_conversations_client  on public.conversations (client_id);
create index if not exists idx_messages_conversation on public.messages (conversation_id, sent_at desc);
create index if not exists idx_messages_waiting_file on public.messages (owner_id, sent_at)
  where media_id is not null and not file_saved and problem is null;
create index if not exists idx_messages_stop_question on public.messages (owner_id) where may_mean_stop;
create index if not exists idx_messages_opened       on public.messages (owner_id) where status = 'opened';
create index if not exists idx_permissions_client    on public.message_permissions (owner_id, client_id, recorded_at desc);
create index if not exists idx_permissions_phone     on public.message_permissions (owner_id, contact_phone, recorded_at desc);
create index if not exists idx_permissions_user      on public.message_permissions (owner_id, contact_user_id, recorded_at desc);
create index if not exists idx_reminder_logs_message on public.reminder_logs (message_id);

-- =========================================================================
-- 3. Keeping messages and conversations in step
-- =========================================================================

-- WhatsApp's news arrives late, repeated and out of order, and can overtake the
-- answer to the request that sent the message. A status therefore only moves
-- forward, whoever writes it.
create or replace function public.keep_message_status() returns trigger
language plpgsql
set search_path = ''
as $$
declare
  steps constant text[] := array['opened', 'pending', 'unsure', 'sent', 'failed', 'delivered', 'read'];
begin
  if array_position(steps, new.status) < array_position(steps, old.status) then
    new.status := old.status;
    new.problem := old.problem;
  end if;
  if new.status in ('delivered', 'read') then
    new.problem := null;
  end if;
  return new;
end
$$;

create or replace trigger keep_message_status
  before update on public.messages
  for each row execute function public.keep_message_status();

-- The conversation carries what the list shows, so the list needs one query.
create or replace function public.update_conversation() returns trigger
language plpgsql
set search_path = ''
as $$
declare
  -- A message that may never have been written does not count yet.
  is_new  boolean := new.status <> 'opened' and (tg_op = 'INSERT' or old.status = 'opened');
  arrived boolean := is_new and new.direction = 'in';
  failed  boolean := tg_op = 'UPDATE' and new.status = 'failed' and old.status <> 'failed';
begin
  -- A saved file changes nothing that anybody sees.
  if tg_op = 'UPDATE' and new.status = old.status and new.problem is not distinct from old.problem then
    return null;
  end if;

  update public.conversations c set
    messages_changed_at = clock_timestamp(),
    -- "Delivered" and "read" are not in the list, so they do not make it load again.
    updated_at = case when is_new or failed then clock_timestamp() else c.updated_at end,
    last_message_at = case when is_new then greatest(c.last_message_at, new.sent_at) else c.last_message_at end,
    last_message_text =
      case when is_new and c.last_message_at > new.sent_at is not true then left(new.body, 200) else c.last_message_text end,
    last_message_direction =
      case when is_new and c.last_message_at > new.sent_at is not true then new.direction else c.last_message_direction end,
    last_inbound_to = case
      when arrived and c.last_inbound_at > new.sent_at is not true then (
        select n.external_id from public.channel_connections n
        where n.owner_id = c.owner_id and n.channel = c.channel
      )
      else c.last_inbound_to
    end,
    last_inbound_at = case when arrived then greatest(c.last_inbound_at, new.sent_at) else c.last_inbound_at end,
    unread_count = c.unread_count + case when arrived then 1 else 0 end,
    last_outbound_at = case
      when is_new and new.direction = 'out' then greatest(c.last_outbound_at, new.sent_at)
      -- A reply that failed did not answer the client.
      when failed then (
        select max(m.sent_at) from public.messages m
        where m.conversation_id = c.id and m.direction = 'out' and m.status not in ('opened', 'failed')
      )
      else c.last_outbound_at
    end
  where c.id = new.conversation_id;
  return null;
end
$$;

create or replace trigger update_conversation
  after insert or update on public.messages
  for each row execute function public.update_conversation();

-- What someone answered in a conversation counts for the person who writes there,
-- and for every client who has that number at this moment. Each client gets an
-- entry of their own, so a "stop" stays when their number is changed later.
create or replace function public.record_contact_permission(
  p_conversation uuid, p_allowed boolean, p_source text, p_note text, p_at timestamptz
) returns void
language sql
set search_path = ''
as $$
  with talk as (
    select c.* from public.conversations c where c.id = p_conversation
  )
  insert into public.message_permissions
    (owner_id, client_id, contact_phone, contact_user_id, allowed, source, note, recorded_at)
  select t.owner_id, null, t.contact_phone, t.contact_user_id, p_allowed, p_source, left(p_note, 200), p_at
  from talk t
  union all
  select t.owner_id, k.id, null, null, p_allowed, p_source, left(p_note, 200), p_at
  from talk t
  join public.clients k on k.owner_id = t.owner_id and (k.id = t.client_id or k.whatsapp_phone = t.contact_phone)
$$;

-- Someone may say "stop" before anybody knows which client it is, or what the
-- number is. As soon as that is known, the "stop" is added there too. An answer
-- that allows messages is not carried over: the agent may have linked the wrong
-- client, and permission must never come from a mistake.
create or replace function public.keep_stop() returns trigger
language plpgsql
set search_path = ''
as $$
declare
  latest public.message_permissions;
begin
  select p.* into latest
  from public.message_permissions p
  where p.owner_id = new.owner_id
    and (p.contact_phone = new.contact_phone or p.contact_user_id = new.contact_user_id)
  order by p.recorded_at desc, p.allowed
  limit 1;
  if latest.allowed is not false then
    return null;
  end if;

  insert into public.message_permissions (owner_id, client_id, allowed, source, note, recorded_at)
  select new.owner_id, k.id, false, latest.source, latest.note, latest.recorded_at
  from public.clients k
  where k.owner_id = new.owner_id and (k.id = new.client_id or k.whatsapp_phone = new.contact_phone)
    and not exists (
      select 1 from public.message_permissions o
      where o.owner_id = k.owner_id and o.client_id = k.id
        and (o.recorded_at > latest.recorded_at or (o.recorded_at = latest.recorded_at and not o.allowed))
    );

  if new.contact_phone is distinct from latest.contact_phone and new.contact_phone is not null then
    insert into public.message_permissions
      (owner_id, contact_phone, contact_user_id, allowed, source, note, recorded_at)
    values
      (new.owner_id, new.contact_phone, new.contact_user_id, false, latest.source, latest.note, latest.recorded_at);
  end if;
  return null;
end
$$;

create or replace trigger keep_stop
  after insert or update of client_id, contact_phone, contact_user_id on public.conversations
  for each row execute function public.keep_stop();

-- =========================================================================
-- 4. What the screens read
--    security_invoker makes a view follow the access rules of whoever asks.
-- =========================================================================

-- Conversations with their client. The client the agent chose comes first.
-- Otherwise it is the only client with that phone number. With two of them,
-- client_id stays empty and client_matches says how many there are.
create or replace view public.conversation_overview with (security_invoker = true) as
select
  c.id, c.owner_id, c.channel, c.contact_phone, c.contact_user_id, c.contact_name,
  c.last_message_at, c.last_message_text, c.last_message_direction,
  c.last_inbound_at, c.last_inbound_to, c.unread_count, c.updated_at,
  c.last_inbound_at is not null and c.last_inbound_at > coalesce(c.last_outbound_at, '-infinity') as needs_reply,
  c.client_id is not null as is_linked,
  coalesce(chosen.id, case when same_number.matches = 1 then same_number.id end) as client_id,
  coalesce(chosen.name, case when same_number.matches = 1 then same_number.name end) as client_name,
  case when chosen.id is not null then 1 else coalesce(same_number.matches, 0) end as client_matches
from public.conversations c
left join public.clients chosen on chosen.id = c.client_id and chosen.owner_id = c.owner_id
left join lateral (
  select count(*)::int as matches, min(k.id::text)::uuid as id, min(k.name) as name
  from public.clients k
  where k.owner_id = c.owner_id and k.whatsapp_phone = c.contact_phone
) same_number on c.client_id is null;

-- The latest answer of each client. One given for a phone number counts for
-- every client with that number. Clients who were never asked are not listed.
create or replace view public.client_permissions with (security_invoker = true) as
select k.id as client_id, k.owner_id, latest.allowed, latest.source, latest.note, latest.recorded_at
from public.clients k
cross join lateral (
  select * from (
    (select p.allowed, p.source, p.note, p.recorded_at from public.message_permissions p
     where p.owner_id = k.owner_id and p.client_id = k.id
     order by p.recorded_at desc, p.allowed limit 1)
    union all
    (select p.allowed, p.source, p.note, p.recorded_at from public.message_permissions p
     where p.owner_id = k.owner_id and p.contact_phone = k.whatsapp_phone
     order by p.recorded_at desc, p.allowed limit 1)
  ) either
  -- If both answers carry the same time, "stop" wins.
  order by recorded_at desc, allowed
  limit 1
) latest;

-- The latest answer that counts for a conversation: the client's, or one given
-- from the number or WhatsApp id that writes there, which can be another one than
-- the client's.
create or replace view public.conversation_permissions with (security_invoker = true) as
select o.id as conversation_id, o.owner_id, latest.allowed, latest.source, latest.note, latest.recorded_at
from public.conversation_overview o
left join public.clients k on k.id = o.client_id and k.owner_id = o.owner_id
cross join lateral (
  select p.allowed, p.source, p.note, p.recorded_at
  from public.message_permissions p
  where p.owner_id = o.owner_id
    and (p.client_id = k.id or p.contact_phone in (k.whatsapp_phone, o.contact_phone) or p.contact_user_id = o.contact_user_id)
  order by p.recorded_at desc, p.allowed
  limit 1
) latest;

-- One small answer that the screens ask for every few seconds. "version" changes
-- when the list has to be loaded again. "chat" changes with every change inside
-- the given conversation, such as "delivered".
create or replace function public.message_pulse(p_conversation uuid default null) returns jsonb
language sql stable
set search_path = ''
as $$
  select jsonb_build_object(
    'version', count(*) || ' ' || coalesce(max(updated_at)::text, ''),
    'unread', count(*) filter (where unread_count > 0),
    'chat', max(messages_changed_at) filter (where id = p_conversation)
  )
  from public.conversations
  where owner_id = (select auth.uid())
$$;

-- The agent says whether a client's message meant that messages must stop.
create or replace function public.answer_stop_question(p_message_id uuid, p_stop boolean) returns void
language plpgsql
set search_path = ''
as $$
declare
  asked public.messages;
begin
  update public.messages m set may_mean_stop = false
  where m.id = p_message_id and m.may_mean_stop
  returning m.* into asked;
  if found and p_stop then
    perform public.record_contact_permission(asked.conversation_id, false, 'client_message', asked.body, now());
  end if;
end
$$;

-- Whether a reminder about these payments may still go out. A run can take
-- minutes, and meanwhile a client may say "stop", pay, or get a message from the
-- agent's own WhatsApp.
create or replace function public.reminder_is_wanted(
  p_client_id uuid, p_payment_ids jsonb, p_message_id uuid, p_quiet_since timestamptz
) returns boolean
language sql stable
set search_path = ''
as $$
  select coalesce((select c.allowed from public.client_permissions c where c.client_id = p_client_id), false)
    and not exists (
      select 1
      from jsonb_array_elements_text(p_payment_ids) as wanted (id)
      left join public.payments a on a.id = wanted.id::uuid
      where a.status is distinct from 'pending'
        or exists (
          select 1 from public.reminder_logs r
          where r.payment_id = a.id and r.created_at > p_quiet_since
            and r.status is distinct from 'failed' and r.message_id is distinct from p_message_id
        )
    )
$$;

-- Writes down a reminder just before it is sent: the message and one log entry per
-- payment, all or nothing. Two runs can overlap and then use the same ids, and
-- each id is accepted once. False means that it must not be sent.
create or replace function public.start_reminder(
  p_client_id uuid, p_message jsonb, p_logs jsonb, p_quiet_since timestamptz
) returns boolean
language plpgsql
set search_path = ''
as $$
declare
  message_id uuid := (p_message ->> 'id')::uuid;
begin
  if not public.reminder_is_wanted(
    p_client_id, (select jsonb_agg(l -> 'payment_id') from jsonb_array_elements(p_logs) l), message_id, p_quiet_since
  ) then
    return false;
  end if;

  insert into public.messages (id, conversation_id, direction, kind, body, template_name, status)
  values (
    message_id, (p_message ->> 'conversation_id')::uuid, 'out', 'template', p_message ->> 'body',
    p_message ->> 'template_name', 'pending'
  );
  insert into public.reminder_logs (id, payment_id, message_id, destination_phone, template_name, status)
  select (l ->> 'id')::uuid, (l ->> 'payment_id')::uuid, message_id, l ->> 'destination_phone', p_message ->> 'template_name', 'pending'
  from jsonb_array_elements(p_logs) l;
  return true;
exception
  when unique_violation then
    return false;
end
$$;

-- =========================================================================
-- 5. The guarded doors
--    These functions run with the rights of the database owner, so each one
--    checks for itself who is asking.
--
--    WhatsApp delivers without a signed-in user. The web server proves that it
--    may write with a key that it works out from its own secret and the webhook
--    id. The database keeps only the hash of that key. The public key together
--    with the address is therefore not enough to add a message, and a key opens
--    exactly one connection.
-- =========================================================================

create or replace function public.connect_channel(
  p_external_id     text,
  p_account_id      text,
  p_webhook_id      text,
  p_server_key_hash text,
  -- Empty keeps what is stored.
  p_access_token    text,
  p_app_secret      text,
  p_display_name    text,
  p_display_address text,
  p_quality         text
) returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  agent uuid := auth.uid();
  connection uuid;
begin
  if agent is null then
    raise exception 'Sign in first.' using errcode = '42501';
  end if;

  insert into public.channel_connections as n
    (owner_id, external_id, account_id, webhook_id, display_name, display_address, quality, checked_at)
  values
    (agent, p_external_id, p_account_id, p_webhook_id, p_display_name, p_display_address, p_quality, now())
  on conflict (owner_id, channel) do update set
    external_id = excluded.external_id,
    account_id = excluded.account_id,
    webhook_id = excluded.webhook_id,
    display_name = excluded.display_name,
    display_address = excluded.display_address,
    quality = excluded.quality,
    checked_at = excluded.checked_at,
    webhook_confirmed_at = case when n.webhook_id = excluded.webhook_id then n.webhook_confirmed_at end,
    last_event_at = case when n.external_id = excluded.external_id then n.last_event_at end,
    problem = null,
    problem_at = null
  returning id into connection;

  update public.channel_secrets s set
    server_key_hash = decode(p_server_key_hash, 'hex'),
    access_token = coalesce(p_access_token, s.access_token),
    app_secret = coalesce(p_app_secret, s.app_secret)
  where s.connection_id = connection;

  if not found then
    insert into public.channel_secrets (connection_id, owner_id, server_key_hash, access_token, app_secret)
    values (connection, agent, decode(p_server_key_hash, 'hex'), p_access_token, p_app_secret);
  end if;

  return connection;
end
$$;

-- The stored secrets, still encrypted, for the web server only.
create or replace function public.channel_secrets_for(p_webhook_id text, p_server_key text)
returns table (external_id text, access_token text, app_secret text)
language sql stable security definer
set search_path = ''
as $$
  select n.external_id, s.access_token, s.app_secret
  from public.channel_connections n
  join public.channel_secrets s on s.connection_id = n.id
  where n.webhook_id = p_webhook_id
    and s.server_key_hash = sha256(convert_to(p_server_key, 'utf8'))
$$;

create or replace function public.receive_channel_events(p_webhook_id text, p_server_key text, p_events jsonb)
returns integer
language plpgsql security definer
set search_path = ''
as $$
declare
  line public.channel_connections;
  event jsonb;
  talk uuid;
  added uuid;
  sent public.messages;
  left_out integer := 0;
  wrong_secret constant text :=
    'A delivery from WhatsApp had a signature that does not match your app secret. Enter the app secret again.';
begin
  -- Taking the row also makes two deliveries for one connection wait for each
  -- other, so they cannot both create the same conversation.
  select n.* into line
  from public.channel_connections n
  join public.channel_secrets s on s.connection_id = n.id
  where n.webhook_id = p_webhook_id
    and s.server_key_hash = sha256(convert_to(p_server_key, 'utf8'))
  for update of n;

  if not found then
    raise exception 'There is no such connection.' using errcode = '42501';
  end if;

  if jsonb_path_exists(p_events, '$[*] ? (@.type == "message" || @.type == "status")') then
    update public.channel_connections n set
      last_event_at = now(),
      problem = nullif(n.problem, wrong_secret)
    where n.id = line.id;
  end if;

  for event in select value from jsonb_array_elements(p_events) loop
    -- An update that cannot be stored is left out and counted. Otherwise it would
    -- keep out everything else in the same delivery, each time WhatsApp repeats it.
    -- Problems of the database itself still stop everything, so that WhatsApp
    -- delivers again.
    begin
      if event ->> 'type' = 'confirmed' then
        update public.channel_connections set webhook_confirmed_at = now() where id = line.id;

      elsif event ->> 'type' = 'refused' then
        update public.channel_connections set problem = wrong_secret, problem_at = now() where id = line.id;

      elsif event ->> 'type' = 'message' then
        select c.id into talk from public.conversations c
        where c.owner_id = line.owner_id and c.channel = line.channel
          and (c.contact_user_id = event ->> 'userId' or c.contact_phone = event ->> 'phone')
        order by (c.contact_user_id = event ->> 'userId') desc nulls last
        limit 1;

        if talk is null then
          insert into public.conversations (owner_id, channel, contact_phone, contact_user_id, contact_name)
          values (line.owner_id, line.channel, event ->> 'phone', event ->> 'userId', event ->> 'name')
          returning id into talk;
        end if;

        insert into public.messages
          (owner_id, conversation_id, direction, kind, body, status, external_id, media_id, media_type, media_name, may_mean_stop, sent_at)
        values (
          line.owner_id, talk, event ->> 'direction', event ->> 'kind', coalesce(event ->> 'body', ''), 'received',
          event ->> 'id', event ->> 'mediaId', event ->> 'mediaType', event ->> 'mediaName',
          -- Nothing to ask when messages have stopped already.
          event -> 'mayMeanStop' = 'true'::jsonb is true and coalesce(
            (select p.allowed from public.conversation_permissions p where p.conversation_id = talk), true
          ),
          least((event ->> 'at')::timestamptz, now())
        )
        on conflict (owner_id, external_id) do nothing
        returning id into added;

        -- A repeated delivery ends here.
        if added is null then
          continue;
        end if;

        update public.conversations c set
          contact_name = coalesce(event ->> 'name', c.contact_name),
          contact_phone = coalesce(c.contact_phone, (
            select event ->> 'phone' where not exists (
              select 1 from public.conversations o
              where o.owner_id = c.owner_id and o.channel = c.channel and o.contact_phone = event ->> 'phone'
            )
          )),
          contact_user_id = case
            when event ->> 'userId' is null or event ->> 'direction' = 'note' then c.contact_user_id
            when exists (
              select 1 from public.conversations o
              where o.owner_id = c.owner_id and o.channel = c.channel and o.id <> c.id
                and o.contact_user_id = event ->> 'userId'
            ) then c.contact_user_id
            else event ->> 'userId'
          end
        where c.id = talk and (
          c.contact_name is distinct from coalesce(event ->> 'name', c.contact_name)
          or (c.contact_phone is null and event ->> 'phone' is not null)
          or c.contact_user_id is distinct from coalesce(event ->> 'userId', c.contact_user_id)
        );

        if event -> 'allowed' in ('true'::jsonb, 'false'::jsonb) then
          perform public.record_contact_permission(
            talk, (event ->> 'allowed')::boolean, 'client_message', event ->> 'body',
            least((event ->> 'at')::timestamptz, now())
          );
          -- A clear answer settles the unclear ones.
          update public.messages m set may_mean_stop = false where m.conversation_id = talk and m.may_mean_stop;
        end if;

      elsif event ->> 'type' = 'status' then
        update public.messages m set status = event ->> 'status', problem = event ->> 'problem'
        where m.owner_id = line.owner_id and m.external_id = event ->> 'id'
          and m.direction = 'out' and m.sent_from = 'connection'
        returning m.* into sent;

        -- "ref" is our own id, which WhatsApp sends back. It finds the message
        -- even when the answer to the sending request was lost.
        if not found and event ->> 'ref' is not null then
          update public.messages m set
            status = event ->> 'status', problem = event ->> 'problem', external_id = event ->> 'id'
          where m.owner_id = line.owner_id and m.id = (event ->> 'ref')::uuid and m.external_id is null
            and m.direction = 'out' and m.sent_from = 'connection'
          returning m.* into sent;
        end if;

        if found then
          update public.reminder_logs r set
            status = case when sent.status = 'failed' then 'failed' else 'sent' end,
            provider_message_id = sent.external_id,
            provider_response = case when sent.status = 'failed' then sent.problem end,
            sent_at = coalesce(r.sent_at, sent.sent_at)
          where r.message_id = sent.id and r.owner_id = line.owner_id;

          update public.conversations c set contact_user_id = event ->> 'userId'
          where c.id = sent.conversation_id and c.contact_user_id is null and event ->> 'userId' is not null
            and not exists (
              select 1 from public.conversations o
              where o.owner_id = c.owner_id and o.channel = c.channel and o.contact_user_id = event ->> 'userId'
            );
        end if;
      end if;
    exception
      when data_exception or integrity_constraint_violation or program_limit_exceeded then
        left_out := left_out + 1;
    end;
  end loop;
  return left_out;
end
$$;

-- =========================================================================
-- 6. Access rules, as in 002
-- =========================================================================
alter table public.channel_connections enable row level security;
alter table public.channel_secrets     enable row level security;
alter table public.conversations       enable row level security;
alter table public.messages            enable row level security;
alter table public.message_permissions enable row level security;

do $$
declare
  old_rule record;
begin
  for old_rule in
    select policyname, tablename
    from pg_policies
    where schemaname = 'public'
      and tablename in ('channel_connections', 'channel_secrets', 'conversations', 'messages', 'message_permissions')
  loop
    execute format('drop policy %I on public.%I', old_rule.policyname, old_rule.tablename);
  end loop;
end
$$;

create policy "Agents use only their own connections" on public.channel_connections
  for all to authenticated
  using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid()));

create policy "Agents use only their own conversations" on public.conversations
  for all to authenticated
  using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid()));

create policy "Agents use only their own messages" on public.messages
  for all to authenticated
  using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid()));

-- Entries can be read and added, never changed or removed, so that a "stop"
-- cannot disappear. They go away only together with their client.
create policy "Agents read only their own permissions" on public.message_permissions
  for select to authenticated
  using (owner_id = (select auth.uid()));

create policy "Agents add only their own permissions" on public.message_permissions
  for insert to authenticated
  with check (owner_id = (select auth.uid()));

revoke all on table
  public.channel_connections, public.channel_secrets, public.conversations, public.messages,
  public.message_permissions, public.conversation_overview, public.client_permissions,
  public.conversation_permissions
  from public, anon, authenticated;

grant select, insert, update, delete on table
  public.channel_connections, public.conversations, public.messages
  to authenticated;

grant select, insert on table public.message_permissions to authenticated;

grant select on table
  public.conversation_overview, public.client_permissions, public.conversation_permissions
  to authenticated;

-- Supabase lets everyone call a new function, so take that back first.
revoke all on function
  public.whatsapp_number(text),
  public.message_pulse(uuid),
  public.answer_stop_question(uuid, boolean),
  public.reminder_is_wanted(uuid, jsonb, uuid, timestamptz),
  public.start_reminder(uuid, jsonb, jsonb, timestamptz),
  public.connect_channel(text, text, text, text, text, text, text, text, text),
  public.channel_secrets_for(text, text),
  public.receive_channel_events(text, text, jsonb),
  public.record_contact_permission(uuid, boolean, text, text, timestamptz),
  public.keep_message_status(),
  public.update_conversation(),
  public.keep_stop()
  from public, anon, authenticated;

grant execute on function
  public.whatsapp_number(text),
  public.message_pulse(uuid),
  public.record_contact_permission(uuid, boolean, text, text, timestamptz),
  public.answer_stop_question(uuid, boolean),
  public.reminder_is_wanted(uuid, jsonb, uuid, timestamptz),
  public.start_reminder(uuid, jsonb, jsonb, timestamptz),
  public.connect_channel(text, text, text, text, text, text, text, text, text),
  public.channel_secrets_for(text, text)
  to authenticated;

grant execute on function
  public.channel_secrets_for(text, text),
  public.receive_channel_events(text, text, jsonb)
  to anon;

-- =========================================================================
-- 7. Received files
--    A private folder per agent in Supabase Storage. The size limit is the same
--    as in src/lib/messages/files.ts.
-- =========================================================================
do $$
begin
  if to_regclass('storage.objects') is null or to_regclass('storage.buckets') is null then
    raise notice 'This project has no Storage. Received files can then only be opened for 7 days.';
    return;
  end if;

  insert into storage.buckets (id, name, public, file_size_limit)
  values ('message-files', 'message-files', false, 16777216)
  on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit;

  drop policy if exists "Agents use only their own message files" on storage.objects;
  create policy "Agents use only their own message files" on storage.objects
    for all to authenticated
    using (bucket_id = 'message-files' and (storage.foldername(name))[1] = (select auth.uid())::text)
    with check (bucket_id = 'message-files' and (storage.foldername(name))[1] = (select auth.uid())::text);
end
$$;

-- ==================== 005: correcting mistakes ====================
-- PolicyDesk: correcting mistakes
--
-- Run this after 004. It is safe to run more than once, and it either finishes
-- completely or changes nothing.
--
-- After this file:
--   * every change to a payment, and every deleted payment, is written down, a
--     deleted payment can be brought back, and a change can be undone. That also
--     works for payments from before the rules of 003
--   * a client can be deleted with everything that belongs to them, but only
--     while that is still what the agent was shown
--   * a "stop" stays with every phone number that a client had when they are deleted



-- All of them at once and always in this order, so that this file cannot stand in
-- the way of another one that waits for the rest.
lock table public.clients, public.policies, public.payments in access exclusive mode;

-- =========================================================================
-- 1. What happened to a payment
--    Written by the database, whichever app made the change. Agents can read it,
--    and nobody can change it. It goes away together with its policy.
-- =========================================================================
create table if not exists public.payment_history (
  id            uuid primary key default gen_random_uuid(),
  owner_id      uuid not null references auth.users (id),
  policy_id     uuid not null,
  -- No link to payments, because a deleted payment is not there any more.
  payment_id    uuid not null,
  action        text not null check (action in ('changed', 'deleted', 'restored')),
  before        jsonb,
  after         jsonb,
  -- The reminders about a deleted payment. Without them, a payment that comes
  -- back could be reminded again too soon.
  reminder_logs jsonb,
  -- The commission that was noted for the payment before this (010).
  commission    jsonb,
  -- PolicyDesk changed it by itself, for example when the premium of its policy changed.
  is_automatic  boolean not null default false,
  happened_at   timestamptz not null default clock_timestamp(),
  constraint payment_history_policy_id_fkey foreign key (policy_id, owner_id)
    references public.policies (id, owner_id) on delete cascade
);

create index if not exists idx_payment_history_payment on public.payment_history (payment_id, happened_at desc);
create index if not exists idx_payment_history_policy  on public.payment_history (owner_id, policy_id, happened_at desc);

create or replace function public.keep_payment_history() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  noted jsonb;
  -- This trigger is the first one. Another one before it means that no agent asked for this change.
  by_itself constant boolean := pg_trigger_depth() > 1;
begin
  if tg_op = 'INSERT' then
    if exists (
      select 1 from public.payment_history h
      where h.payment_id = new.id and h.owner_id = new.owner_id and h.action = 'deleted'
    ) then
      insert into public.payment_history (owner_id, policy_id, payment_id, action, after)
      values (new.owner_id, new.policy_id, new.id, 'restored', to_jsonb(new));
    end if;
    return null;
  end if;

  -- Commission comes with 010. The insurance type goes along, because a rate can belong to it.
  if to_regclass('public.commission_expected') is not null then
    execute 'select to_jsonb(e) || jsonb_build_object(''insurance_type_id'', p.insurance_type_id)
      from public.commission_expected e join public.policies p on p.id = e.policy_id where e.payment_id = $1'
      into noted using old.id;
  end if;

  if tg_op = 'UPDATE' then
    if to_jsonb(new) is distinct from to_jsonb(old) then
      insert into public.payment_history (owner_id, policy_id, payment_id, action, before, after, commission, is_automatic)
      values (new.owner_id, new.policy_id, new.id, 'changed', to_jsonb(old), to_jsonb(new), noted, by_itself);
    end if;
    return null;
  end if;

  -- When the whole policy is deleted, it is gone already and there is nothing to
  -- write down.
  if exists (select 1 from public.policies p where p.id = old.policy_id and p.owner_id = old.owner_id) then
    insert into public.payment_history (owner_id, policy_id, payment_id, action, before, commission, is_automatic, reminder_logs)
    values (
      old.owner_id, old.policy_id, old.id, 'deleted', to_jsonb(old), noted, by_itself,
      (select jsonb_agg(to_jsonb(r)) from public.reminder_logs r where r.payment_id = old.id and r.owner_id = old.owner_id)
    );
  end if;
  return old;
end
$$;

-- Triggers run in the order of their names. This one has to come before the one
-- that changes the commission (010).
create or replace trigger keep_payment_history
  after insert or update on public.payments
  for each row execute function public.keep_payment_history();

-- Before, while the reminders are still there.
create or replace trigger keep_deleted_payment
  before delete on public.payments
  for each row execute function public.keep_payment_history();

-- Some payments are older than the rules of 003 and break them: marked as paid,
-- without the day it was paid. They may stay, and may come back as they were. Only
-- the two functions below can set this mark. Whoever changes such a payment has to
-- follow the rules again.
alter table public.payments add column if not exists is_from_before boolean not null default false;

create or replace function public.check_mark_from_before() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user in ('anon', 'authenticated') then
    new.is_from_before := false;
  end if;
  return new;
end
$$;

create or replace trigger check_mark_from_before
  before insert or update on public.payments
  for each row when (new.is_from_before)
  execute function public.check_mark_from_before();

alter table public.payments
  drop constraint if exists payments_amount_due_positive,
  drop constraint if exists payments_amount_paid_not_negative,
  drop constraint if exists payments_paid_has_amount_and_date,
  drop constraint if exists payments_dates_are_real;

alter table public.payments
  add constraint payments_amount_due_positive
    check (is_from_before or (amount_due > 0 and amount_due <> 'NaN')) not valid,
  add constraint payments_amount_paid_not_negative
    check (is_from_before or (amount_paid >= 0 and amount_paid <> 'NaN')) not valid,
  add constraint payments_paid_has_amount_and_date
    check (is_from_before or (status <> 'paid' or (coalesce(amount_paid, 0) > 0 and paid_on is not null))) not valid,
  add constraint payments_dates_are_real
    check (is_from_before or (isfinite(due_date) and isfinite(paid_on))) not valid;

-- Puts a deleted payment back as it was, with its reminders. False means that
-- there is nothing to bring back: the payment is there again, or its policy is gone.
-- It runs with the rights of the owner of the tables, for the mark above. So it looks
-- only at what the database itself wrote down about payments of this agent.
create or replace function public.restore_payment(p_payment_id uuid) returns boolean
language plpgsql security definer
set search_path = ''
as $$
declare
  agent constant uuid := auth.uid();
  gone public.payment_history;
begin
  select h.* into gone from public.payment_history h
  where h.payment_id = p_payment_id and h.owner_id = agent and h.action = 'deleted'
  order by h.happened_at desc
  limit 1;
  if not found then
    return false;
  end if;

  begin
    insert into public.payments
    select (jsonb_populate_record(null::public.payments, gone.before || '{"is_from_before": false}')).*
    on conflict do nothing;
  exception when check_violation then
    -- It was like this before the rules.
    insert into public.payments
    select (jsonb_populate_record(null::public.payments, gone.before || '{"is_from_before": true}')).*
    on conflict do nothing;
  end;
  if not found then
    return false;
  end if;

  insert into public.reminder_logs
  -- When the conversation was deleted since, the reminder still counts.
  select (jsonb_populate_record(l, case
    when exists (select 1 from public.messages m where m.id = l.message_id and m.owner_id = agent) then '{}' else '{"message_id": null}'
  end::jsonb)).*
  from jsonb_populate_recordset(null::public.reminder_logs, coalesce(gone.reminder_logs, '[]')) l;
  return true;
end
$$;

-- What an agent can correct in a payment.
create or replace function public.payment_facts(p_payment jsonb) returns jsonb
language sql immutable
set search_path = ''
as $$
  select jsonb_build_object(
    'amount_due', p_payment -> 'amount_due', 'due_date', p_payment -> 'due_date', 'status', p_payment -> 'status',
    'amount_paid', p_payment -> 'amount_paid', 'paid_on', p_payment -> 'paid_on'
  )
$$;

-- Takes the last change of a payment back, while the payment is still as p_seen
-- says. False means that it is not, and nothing was changed. It has the same rights as
-- restore_payment, for the same reason.
create or replace function public.undo_payment_change(p_payment_id uuid, p_seen jsonb) returns boolean
language plpgsql security definer
set search_path = ''
as $$
declare
  now_there public.payments;
  last_change public.payment_history;
  earlier public.payments;
begin
  select a.* into now_there from public.payments a
  where a.id = p_payment_id and a.owner_id = (select auth.uid())
  for update;
  select h.* into last_change from public.payment_history h
  where h.payment_id = now_there.id and h.owner_id = now_there.owner_id
  order by h.happened_at desc
  limit 1;
  if last_change.action is distinct from 'changed'
    or public.payment_facts(to_jsonb(now_there)) <> public.payment_facts(p_seen)
    or public.payment_facts(to_jsonb(now_there)) <> public.payment_facts(last_change.after)
  then
    return false;
  end if;

  earlier := jsonb_populate_record(now_there, public.payment_facts(last_change.before) || '{"is_from_before": false}');
  begin
    update public.payments a
    set (amount_due, due_date, status, amount_paid, paid_on, is_from_before)
      = (earlier.amount_due, earlier.due_date, earlier.status, earlier.amount_paid, earlier.paid_on, false)
    where a.id = now_there.id;
  exception when check_violation then
    update public.payments a
    set (amount_due, due_date, status, amount_paid, paid_on, is_from_before)
      = (earlier.amount_due, earlier.due_date, earlier.status, earlier.amount_paid, earlier.paid_on, true)
    where a.id = now_there.id;
  end;
  return true;
end
$$;

-- =========================================================================
-- 2. A "stop" outlives its client
--    What is recorded about a client goes away with them. If they come back later
--    under one of their numbers, nobody would know that they had said "stop".
-- =========================================================================

-- Kept by the database.
alter table public.clients add column if not exists former_phones text[] not null default '{}';

-- Every number in a text like "98765 43210 / 98450 12345". WhatsApp cannot use such a
-- text, but the person has these numbers.
create or replace function public.whatsapp_numbers(p_typed text) returns text[]
language sql immutable
set search_path = ''
as $$
  select coalesce(array_agg(distinct n.number) filter (where n.number is not null), '{}')
  from (
    select public.whatsapp_number(part) as number
    from unnest(p_typed || regexp_split_to_array(lower(p_typed), '[/,;|&]+|\s+(or|and)\s+|\s{2,}|[\n\r]+')) part
  ) n
$$;

create or replace function public.keep_former_phone() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.former_phones := array(
    select distinct number from unnest(old.former_phones || public.whatsapp_numbers(old.phone)) number order by number
  );
  return new;
end
$$;

create or replace trigger keep_former_phone
  before update of phone on public.clients
  for each row when (new.phone is distinct from old.phone)
  execute function public.keep_former_phone();

create or replace function public.keep_stop_of_deleted_client() returns trigger
language plpgsql
set search_path = ''
as $$
declare
  latest public.client_permissions;
begin
  select p.* into latest from public.client_permissions p
  where p.client_id = old.id and p.owner_id = old.owner_id;
  if latest.allowed is not false then
    return old;
  end if;

  -- Only that they said stop, and when. The note may say more about the person.
  insert into public.message_permissions (owner_id, contact_phone, contact_user_id, allowed, source, recorded_at)
  select distinct old.owner_id, contact.phone, contact.user_id, false, latest.source, latest.recorded_at
  from (
    select number as phone, null::text as user_id from unnest(public.whatsapp_numbers(old.phone)) number
    union
    -- A number that another client has by now says nothing about them.
    select number, null from unnest(old.former_phones) number
    where not exists (
      select 1 from public.clients k where k.owner_id = old.owner_id and k.id <> old.id and k.whatsapp_phone = number
    )
    union
    select c.contact_phone, c.contact_user_id from public.conversations c
    where c.client_id = old.id and c.owner_id = old.owner_id
  ) contact
  where (contact.phone is not null or contact.user_id is not null)
    and not exists (
      select 1 from public.message_permissions p
      where p.owner_id = old.owner_id and p.client_id is null and not p.allowed and p.recorded_at >= latest.recorded_at
        and (p.contact_phone = contact.phone or p.contact_user_id = contact.user_id)
    );
  return old;
end
$$;

create or replace trigger keep_stop_of_deleted_client
  before delete on public.clients
  for each row execute function public.keep_stop_of_deleted_client();

-- =========================================================================
-- 3. Deleting a client with everything that belongs to them
-- =========================================================================

-- What would go, for the agent to look at first. Empty when there is no such client.
create or replace function public.client_contents(p_client_id uuid) returns jsonb
language plpgsql stable
set search_path = ''
as $$
declare
  contents jsonb;
  files bigint := 0;
begin
  select jsonb_build_object(
    'policies', (select count(*) from public.policies p where p.client_id = c.id),
    'payments', count(a.id),
    'unpaid', count(a.id) filter (where a.status <> 'paid'),
    'owed', coalesce(sum(greatest(coalesce(a.amount_due, 0) - coalesce(a.amount_paid, 0), 0)) filter (where a.status <> 'paid'), 0),
    'received', coalesce(sum(a.amount_paid) filter (where a.status = 'paid'), 0),
    'reminders', (
      select count(*) from public.reminder_logs r
      join public.payments a2 on a2.id = r.payment_id
      join public.policies p2 on p2.id = a2.policy_id
      where p2.client_id = c.id
    ),
    'permissions', (select count(*) from public.message_permissions m where m.client_id = c.id)
  ) into contents
  from public.clients c
  left join public.policies p on p.client_id = c.id
  left join public.payments a on a.policy_id = p.id
  where c.id = p_client_id
  group by c.id;

  -- Policy documents come with 012.
  if to_regclass('public.policy_files') is not null then
    execute 'select count(*) from public.policy_files f join public.policies p on p.id = f.policy_id
      where p.client_id = $1 and f.size is not null' into files using p_client_id;
  end if;
  return contents || jsonb_build_object('files', files);
end
$$;

-- Deletes the client only while everything is still as it was shown. Otherwise it
-- returns what there is now, and nothing is deleted. Empty means deleted.
create or replace function public.delete_client(p_client_id uuid, p_seen jsonb) returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  current_contents jsonb;
begin
  -- Nothing can be added to these rows while they are held.
  perform 1 from public.clients c where c.id = p_client_id for update;
  if not found then
    raise exception 'This client does not exist any more.' using errcode = 'P0002';
  end if;
  perform 1 from public.policies p where p.client_id = p_client_id order by p.id for update;
  perform 1 from public.payments a join public.policies p on p.id = a.policy_id
    where p.client_id = p_client_id order by a.id for update of a;

  current_contents := public.client_contents(p_client_id);
  if current_contents is distinct from p_seen then
    return current_contents;
  end if;
  delete from public.clients c where c.id = p_client_id;
  return null;
end
$$;

-- =========================================================================
-- 4. Access rules, as in 002
-- =========================================================================
alter table public.payment_history enable row level security;

drop policy if exists "Agents read only their own payment history" on public.payment_history;
create policy "Agents read only their own payment history" on public.payment_history
  for select to authenticated
  using (owner_id = (select auth.uid()));

revoke all on table public.payment_history from public, anon, authenticated;
grant select on table public.payment_history to authenticated;

revoke all on function
  public.keep_payment_history(),
  public.check_mark_from_before(),
  public.restore_payment(uuid),
  public.payment_facts(jsonb),
  public.undo_payment_change(uuid, jsonb),
  public.whatsapp_numbers(text),
  public.keep_former_phone(),
  public.keep_stop_of_deleted_client(),
  public.client_contents(uuid),
  public.delete_client(uuid, jsonb)
  from public, anon, authenticated;

grant execute on function
  public.restore_payment(uuid),
  public.payment_facts(jsonb),
  public.undo_payment_change(uuid, jsonb),
  public.whatsapp_numbers(text),
  public.client_contents(uuid),
  public.delete_client(uuid, jsonb)
  to authenticated;

-- ==================== 006: importing spreadsheets ====================
-- PolicyDesk: importing spreadsheets
--
-- Run this after 005. It is safe to run more than once, and it either finishes
-- completely or changes nothing.
--
-- After this file:
--   * an import writes everything or nothing, and only while PolicyDesk still has
--     what the preview was worked out from
--   * a whole import can be taken back
--   * a policy can also be paid half-yearly or once



-- All of them at once and always in this order, so that this file cannot stand in
-- the way of another one that waits for the rest.
lock table public.clients, public.insurance_types, public.policies, public.payments in access exclusive mode;

-- =========================================================================
-- 1. More ways to pay a premium
-- =========================================================================
alter table public.policies drop constraint if exists policies_frequency_check;
alter table public.policies add constraint policies_frequency_check
  check (frequency in ('monthly', 'quarterly', 'half_yearly', 'yearly', 'single'));

-- =========================================================================
-- 2. Imports, and which records came with each
-- =========================================================================
create table if not exists public.imports (
  -- Chosen by the web app, so that a second click cannot import twice.
  id         uuid primary key,
  owner_id   uuid not null default auth.uid() references auth.users (id),
  file_name  text not null,
  -- How many records of each kind were added.
  added      jsonb not null default '{}',
  created_at timestamptz not null default now(),
  undone_at  timestamptz,
  unique (id, owner_id)
);

alter table public.insurance_types add column if not exists import_id uuid;
alter table public.clients         add column if not exists import_id uuid;
alter table public.policies        add column if not exists import_id uuid;
alter table public.payments        add column if not exists import_id uuid;

-- When an agent last changed something, so that taking back an import cannot
-- quietly throw away later work. For payments there is payment_history.
alter table public.clients  add column if not exists changed_at timestamptz;
alter table public.policies add column if not exists changed_at timestamptz;

alter table public.insurance_types drop constraint if exists insurance_types_import_id_fkey;
alter table public.clients         drop constraint if exists clients_import_id_fkey;
alter table public.policies        drop constraint if exists policies_import_id_fkey;
alter table public.payments        drop constraint if exists payments_import_id_fkey;

alter table public.insurance_types add constraint insurance_types_import_id_fkey
  foreign key (import_id, owner_id) references public.imports (id, owner_id) on delete set null (import_id);
alter table public.clients add constraint clients_import_id_fkey
  foreign key (import_id, owner_id) references public.imports (id, owner_id) on delete set null (import_id);
alter table public.policies add constraint policies_import_id_fkey
  foreign key (import_id, owner_id) references public.imports (id, owner_id) on delete set null (import_id);
alter table public.payments add constraint payments_import_id_fkey
  foreign key (import_id, owner_id) references public.imports (id, owner_id) on delete set null (import_id);

create index if not exists idx_imports_owner          on public.imports (owner_id, created_at desc);
create index if not exists idx_insurance_types_import on public.insurance_types (import_id) where import_id is not null;
create index if not exists idx_clients_import         on public.clients (import_id) where import_id is not null;
create index if not exists idx_policies_import        on public.policies (import_id) where import_id is not null;
create index if not exists idx_payments_import        on public.payments (import_id) where import_id is not null;

create or replace function public.note_change() returns trigger
language plpgsql
set search_path = ''
as $$
declare
  -- Columns that the database keeps by itself, and whether payments are created, which is no detail of the
  -- policy that could be lost. Generated ones are still empty here.
  own_work constant text[] := array[
    'changed_at', 'import_id', 'due_day', 'instalments_from', 'missed_from', 'auto_instalments', 'former_phones',
    'whatsapp_phone', 'search_text'
  ];
begin
  -- A change that another trigger makes follows from something else, and is not the agent's own.
  if pg_trigger_depth() = 1 and to_jsonb(new) - own_work is distinct from to_jsonb(old) - own_work then
    new.changed_at := clock_timestamp();
  end if;
  return new;
end
$$;

create or replace trigger note_change
  before update on public.clients
  for each row execute function public.note_change();

create or replace trigger note_change
  before update on public.policies
  for each row execute function public.note_change();

-- =========================================================================
-- 3. Importing
-- =========================================================================

-- Changes whenever a record is added or deleted. The preview remembers it, and
-- the import only runs while it is still the same.
create or replace function public.book_state() returns text
language sql stable
set search_path = ''
as $$
  select concat_ws(' ',
    (select count(*) || '/' || coalesce(max(created_at)::text, '') from public.clients where owner_id = (select auth.uid())),
    (select count(*) || '/' || coalesce(max(created_at)::text, '') from public.insurance_types where owner_id = (select auth.uid())),
    (select count(*) || '/' || coalesce(max(created_at)::text, '') from public.policies where owner_id = (select auth.uid())),
    (select count(*) || '/' || coalesce(max(created_at)::text, '') from public.payments where owner_id = (select auth.uid()))
  )
$$;

-- Adds the records of one table. Only columns that the records name are written,
-- so the others keep their defaults.
create or replace function public.insert_imported(p_table text, p_records jsonb, p_import uuid) returns integer
language plpgsql
set search_path = ''
as $$
declare
  columns text;
  added integer;
begin
  if p_table not in ('insurers', 'insurance_types', 'clients', 'policies', 'payments') then
    raise exception 'Records of this kind cannot be imported.';
  end if;
  if coalesce(jsonb_array_length(p_records), 0) = 0 then
    return 0;
  end if;

  select string_agg(quote_ident(a.attname), ', ') into columns
  from pg_catalog.pg_attribute a
  where a.attrelid = ('public.' || p_table)::regclass and a.attnum > 0 and not a.attisdropped and a.attgenerated = ''
    and a.attname not in ('owner_id', 'import_id', 'created_at', 'changed_at')
    and p_records -> 0 ? a.attname;

  execute format(
    'insert into public.%1$I (%2$s, import_id) select %2$s, $2 from jsonb_populate_recordset(null::public.%1$I, $1)',
    p_table, columns
  ) using p_records, p_import;
  get diagnostics added = row_count;
  return added;
end
$$;

-- Writes a whole import or nothing. Answers with what was added, or with null when
-- PolicyDesk is not as it was for the preview. The same id a second time adds
-- nothing and gives the first answer again. When that import was taken back since, the
-- answer is null as well.
create or replace function public.run_import(p_id uuid, p_state text, p_file_name text, p_records jsonb) returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  agent uuid := auth.uid();
  result jsonb;
  is_undone boolean;
begin
  -- One import at a time for each agent.
  perform pg_advisory_xact_lock(hashtextextended('import ' || agent, 0));

  select i.added, i.undone_at is not null into result, is_undone from public.imports i where i.id = p_id;
  if found then
    return case when not is_undone then result end;
  end if;
  if public.book_state() is distinct from p_state then
    return null;
  end if;

  insert into public.imports (id, file_name) values (p_id, left(p_file_name, 200));
  result := jsonb_build_object(
    -- That table comes with 010.
    'insurers',        public.insert_imported('insurers', p_records -> 'insurers', p_id),
    'insurance_types', public.insert_imported('insurance_types', p_records -> 'insurance_types', p_id),
    'clients',         public.insert_imported('clients', p_records -> 'clients', p_id),
    'policies',        public.insert_imported('policies', p_records -> 'policies', p_id),
    'payments',        public.insert_imported('payments', p_records -> 'payments', p_id)
  );
  update public.imports set added = result where id = p_id;
  return result;
end
$$;

-- =========================================================================
-- 4. Taking an import back
-- =========================================================================

-- What was done with the imported records since. It would be lost as well.
create or replace function public.work_since_import(p_id uuid) returns jsonb
language plpgsql stable
set search_path = ''
as $$
declare
  work jsonb;
  rates bigint := 0;
begin
  select jsonb_build_object(
    'changed_clients', (select count(*) from public.clients c where c.import_id = p_id and c.changed_at is not null),
    'changed_policies', (select count(*) from public.policies p where p.import_id = p_id and p.changed_at is not null),
    'changed_payments', (
      select count(*) from public.payments a
      where a.import_id = p_id
        and exists (select 1 from public.payment_history h where h.payment_id = a.id and not h.is_automatic)
    ),
    'added_policies', (
      select count(*) from public.policies p join public.clients c on c.id = p.client_id
      where c.import_id = p_id and p.import_id is distinct from p_id
    ),
    'added_payments', (
      select count(*) from public.payments a
      join public.policies p on p.id = a.policy_id
      join public.clients c on c.id = p.client_id
      where (p.import_id = p_id or c.import_id = p_id) and a.import_id is distinct from p_id
        -- Instalments that the database created by itself (007) are nobody's work until somebody changes one.
        and (
          to_jsonb(a) ->> 'instalment_on' is null
          or exists (select 1 from public.payment_history h where h.payment_id = a.id and not h.is_automatic)
        )
    ),
    'reminders', (
      select count(*) from public.reminder_logs r
      join public.payments a on a.id = r.payment_id
      join public.policies p on p.id = a.policy_id
      join public.clients c on c.id = p.client_id
      where p_id in (a.import_id, p.import_id, c.import_id)
    ),
    'permissions', (
      select count(*) from public.message_permissions m join public.clients c on c.id = m.client_id where c.import_id = p_id
    )
  ) into work;

  -- Commission comes with 010. A rate goes away with its policy, and with its type of insurance unless
  -- another policy keeps that type.
  if to_regclass('public.commission_rates') is not null then
    execute $count$
      with going as (
        select p.id from public.policies p join public.clients c on c.id = p.client_id where $1 in (p.import_id, c.import_id)
      )
      select count(*) from public.commission_rates r
      where r.policy_id in (select g.id from going g)
        or r.insurance_type_id in (
          select t.id from public.insurance_types t
          where t.import_id = $1 and not exists (
            select 1 from public.policies p where p.insurance_type_id = t.id and p.id not in (select g.id from going g)
          )
        )
    $count$ into rates using p_id;
  end if;
  return work || jsonb_build_object('commission_rates', rates);
end
$$;

-- Deletes everything that an import added. When there is later work on it, nothing
-- is deleted and the answer says what that is. The agent can then accept to lose
-- exactly that. Null means that the import is taken back.
create or replace function public.undo_import(p_id uuid, p_accept jsonb default null) returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  work jsonb;
begin
  perform pg_advisory_xact_lock(hashtextextended('import ' || auth.uid(), 0));
  perform 1 from public.imports i where i.id = p_id and i.undone_at is null for update;
  if not found then
    raise exception 'This import does not exist or was already undone.' using errcode = 'P0002';
  end if;

  perform 1 from public.clients c where c.import_id = p_id order by c.id for update;
  perform 1 from public.policies p where p.import_id = p_id order by p.id for update;
  perform 1 from public.payments a where a.import_id = p_id order by a.id for update;
  work := public.work_since_import(p_id);
  if work is distinct from p_accept and exists (select 1 from jsonb_each_text(work) w where w.value <> '0') then
    return work;
  end if;

  delete from public.payments a where a.import_id = p_id;
  delete from public.policies p where p.import_id = p_id;
  delete from public.clients c where c.import_id = p_id;
  -- A type that other policies use by now stays.
  delete from public.insurance_types t
  where t.import_id = p_id and not exists (select 1 from public.policies p where p.insurance_type_id = t.id);
  if to_regclass('public.insurers') is not null then
    delete from public.insurers i
    where i.import_id = p_id
      and not exists (select 1 from public.policies p where p.insurer_id = i.id)
      and not exists (select 1 from public.commission_rates r where r.insurer_id = i.id)
      and not exists (select 1 from public.commission_received r where r.insurer_id = i.id);
  end if;
  update public.imports set undone_at = now() where id = p_id;
  return null;
end
$$;

-- =========================================================================
-- 5. Access rules, as in 002
-- =========================================================================
alter table public.imports enable row level security;

drop policy if exists "Agents use only their own imports" on public.imports;
create policy "Agents use only their own imports" on public.imports
  for all to authenticated
  using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid()));

revoke all on table public.imports from public, anon, authenticated;
grant select, insert, update, delete on table public.imports to authenticated;

revoke all on function
  public.note_change(),
  public.book_state(),
  public.insert_imported(text, jsonb, uuid),
  public.run_import(uuid, text, text, jsonb),
  public.work_since_import(uuid),
  public.undo_import(uuid, jsonb)
  from public, anon, authenticated;

grant execute on function
  public.book_state(),
  public.insert_imported(text, jsonb, uuid),
  public.run_import(uuid, text, text, jsonb),
  public.work_since_import(uuid),
  public.undo_import(uuid, jsonb)
  to authenticated;

-- ==================== 007: instalments and renewals ====================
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

-- ==================== 008: what kind of insurance a type is ====================
-- PolicyDesk: what kind of insurance a type is
--
-- Run this after 007. It is safe to run more than once, and it either finishes
-- completely or changes nothing.
--
-- How long a premium can be paid late depends on the kind of insurance. Agents name
-- their types as they like, so the kind is a detail of its own.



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

-- ==================== 009: searching ====================
-- PolicyDesk: searching
--
-- Run this after 008. It is safe to run more than once, and it either finishes
-- completely or changes nothing.
--
-- After this file, one search looks through names, phone numbers, email addresses,
-- policy numbers and the new vehicle numbers, whatever the spaces, signs and
-- capital letters are.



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

-- ==================== 010: commission ====================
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

-- ==================== 011: families ====================
-- PolicyDesk: families
--
-- Run this after 010. It is safe to run more than once, and it either finishes
-- completely or changes nothing.
--
-- After this file, clients can be put together as a family with one of them as the
-- contact, who can be told about the payments of all.



-- All of them at once and always in this order, so that this file cannot stand in
-- the way of another one that waits for the rest.
lock table public.clients in access exclusive mode;

create table if not exists public.families (
  id                uuid primary key default gen_random_uuid(),
  owner_id          uuid not null default auth.uid() references auth.users (id),
  name              text not null check (btrim(name) <> ''),
  -- One of its members. Empty until the agent chooses one.
  contact_client_id uuid,
  created_at        timestamptz not null default now(),
  unique (id, owner_id),
  constraint families_contact_client_id_fkey foreign key (contact_client_id, owner_id)
    references public.clients (id, owner_id) on delete set null (contact_client_id)
);
create index if not exists idx_families_owner   on public.families (owner_id);
create index if not exists idx_families_contact on public.families (contact_client_id);

alter table public.clients add column if not exists family_id uuid;
alter table public.clients drop constraint if exists clients_family_id_fkey;
alter table public.clients add constraint clients_family_id_fkey
  foreign key (family_id, owner_id) references public.families (id, owner_id) on delete set null (family_id);
create index if not exists idx_clients_family on public.clients (family_id) where family_id is not null;

-- What a family owes must not be told to somebody who does not belong to it.
create or replace function public.check_family_contact() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.contact_client_id is not null and not exists (
    select 1 from public.clients c where c.id = new.contact_client_id and c.family_id = new.id
  ) then
    raise exception 'The contact has to be a member of the family.' using errcode = '23514';
  end if;
  return new;
end
$$;

create or replace trigger check_family_contact
  before insert or update of contact_client_id on public.families
  for each row when (new.contact_client_id is not null)
  execute function public.check_family_contact();

-- Whoever leaves is no longer the contact, and a family without members goes away.
create or replace function public.leave_family() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  update public.families f set contact_client_id = null where f.id = old.family_id and f.contact_client_id = old.id;
  delete from public.families f
  where f.id = old.family_id and not exists (select 1 from public.clients c where c.family_id = f.id);
  return null;
end
$$;

create or replace trigger leave_family
  after update of family_id on public.clients
  for each row when (old.family_id is not null and new.family_id is distinct from old.family_id)
  execute function public.leave_family();

create or replace trigger leave_family_when_deleted
  after delete on public.clients
  for each row when (old.family_id is not null)
  execute function public.leave_family();

-- Unpaid premiums that are due between two days, for lists and for messages. With
-- p_with_overdue also everything older.
create or replace function public.due_list(p_from date, p_until date, p_with_overdue boolean default false)
returns table (
  payment_id uuid, due_date date, owed numeric, policy_id uuid, policy_number text, vehicle_number text, insurance_type text,
  client_id uuid, client_name text, client_phone text, family_id uuid, family_name text, contact_id uuid, contact_name text, contact_phone text
)
language sql stable
set search_path = ''
as $$
  select a.id, a.due_date, greatest(coalesce(a.amount_due, 0) - coalesce(a.amount_paid, 0), 0),
    p.id, p.policy_number, p.vehicle_number, t.name,
    c.id, c.name, c.phone, f.id, f.name, k.id, k.name, k.phone
  from public.payments a
  join public.policies p on p.id = a.policy_id
  join public.insurance_types t on t.id = p.insurance_type_id
  join public.clients c on c.id = p.client_id
  left join public.families f on f.id = c.family_id
  left join public.clients k on k.id = f.contact_client_id
  where a.owner_id = (select auth.uid()) and a.status <> 'paid'
    and a.due_date <= p_until and (p_with_overdue or a.due_date >= p_from)
  order by a.due_date, c.name, a.id
$$;

alter table public.families enable row level security;
drop policy if exists "Agents use only their own families" on public.families;
create policy "Agents use only their own families" on public.families
  for all to authenticated
  using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid()));

revoke all on table public.families from public, anon, authenticated;
grant select, insert, update, delete on table public.families to authenticated;

revoke all on function
  public.check_family_contact(), public.leave_family(), public.due_list(date, date, boolean)
  from public, anon, authenticated;
grant execute on function public.due_list(date, date, boolean) to authenticated;

-- ==================== 012: policy documents ====================
-- PolicyDesk: policy documents
--
-- Run this after 011. It is safe to run more than once, and it either finishes
-- completely or changes nothing.
--
-- After this file, PDF files can be kept with a policy, in a private folder per
-- agent. A file goes away with its policy, also when the client is deleted.



-- All of them at once and always in this order, so that this file cannot stand in
-- the way of another one that waits for the rest.
lock table public.policies in access exclusive mode;

create table if not exists public.policy_files (
  -- The file is stored as "<owner_id>/<id>".
  id         uuid primary key default gen_random_uuid(),
  owner_id   uuid not null default auth.uid() references auth.users (id),
  policy_id  uuid not null,
  file_name  text not null check (btrim(file_name) <> '' and length(file_name) <= 200),
  -- Bytes. Empty until the file has arrived and was checked.
  size       integer check (size > 0),
  created_at timestamptz not null default now(),
  constraint policy_files_policy_id_fkey foreign key (policy_id, owner_id)
    references public.policies (id, owner_id) on delete cascade
);
create index if not exists idx_policy_files_policy on public.policy_files (policy_id);
create index if not exists idx_policy_files_owner  on public.policy_files (owner_id, created_at);

-- Files that nothing points at any more. The database cannot delete them from the
-- folder itself, so the web app does, and tries again until it worked.
create table if not exists public.removed_files (
  id         uuid not null,
  owner_id   uuid not null references auth.users (id),
  removed_at timestamptz not null default now(),
  primary key (owner_id, id)
);

create or replace function public.note_removed_file() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  insert into public.removed_files (id, owner_id) values (old.id, old.owner_id) on conflict do nothing;
  return null;
end
$$;

create or replace trigger note_removed_file
  after delete on public.policy_files
  for each row execute function public.note_removed_file();

-- A document is work on the policy. Taking back an import asks before it is lost.
create or replace function public.note_added_file() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  update public.policies p set changed_at = clock_timestamp() where p.id = new.policy_id;
  return null;
end
$$;

create or replace trigger note_added_file
  after insert on public.policy_files
  for each row execute function public.note_added_file();

do $$
declare
  t text;
begin
  foreach t in array array['policy_files', 'removed_files'] loop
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

revoke all on function public.note_removed_file(), public.note_added_file() from public, anon, authenticated;

-- The folder. Size and type are the same as in src/features/policies/policy-files.ts.
do $$
begin
  if to_regclass('storage.objects') is null or to_regclass('storage.buckets') is null then
    raise notice 'This project has no Storage. Policy documents cannot be saved then.';
    return;
  end if;

  insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  values ('policy-files', 'policy-files', false, 10485760, array['application/pdf'])
  on conflict (id) do update
    set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

  drop policy if exists "Agents use only their own policy files" on storage.objects;
  create policy "Agents use only their own policy files" on storage.objects
    for all to authenticated
    using (bucket_id = 'policy-files' and (storage.foldername(name))[1] = (select auth.uid())::text)
    with check (bucket_id = 'policy-files' and (storage.foldername(name))[1] = (select auth.uid())::text);
end
$$;

-- ==================== 013: one policy cannot stop the night run ====================
-- PolicyDesk: one policy cannot stop the night run
--
-- Every night the database creates the next payments for all agents in one go. Until now a single policy that could
-- not be worked out stopped the run for everybody.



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

comment on function public.ensure_instalments() is 'Goes on after a policy that fails, when it runs for everybody.';

-- ==================== 014: files with the same headings are read the same way ====================
-- PolicyDesk: files with the same headings are read the same way
--
-- Every agent has a spreadsheet of their own. What they said about its columns once is kept with the import, so
-- that the next file with the same headings needs no answers.



-- One entry for each sheet: its headings, what it holds and which column is what. No rows of the file.
alter table public.imports add column if not exists layouts jsonb not null default '[]';

alter table public.imports drop constraint if exists imports_layouts_is_list;
alter table public.imports add constraint imports_layouts_is_list check (jsonb_typeof(layouts) = 'array');

-- ==================== 015: notifications about new messages and payments ====================
-- PolicyDesk: notifications about new messages and payments
--
-- Every browser or phone that wants notifications has one row. The web server sends them while nobody is signed in,
-- so it asks through functions that only answer to its own key, as the ones for WhatsApp's deliveries do.



create table if not exists public.notification_devices (
  id              uuid primary key default gen_random_uuid(),
  owner_id        uuid not null default auth.uid() references auth.users (id) on delete cascade,
  kind            text not null constraint notification_devices_kind check (kind in ('web', 'android')),
  -- Where the browser's or the phone's own service takes a notification for this device.
  address         text not null constraint notification_devices_address check (length(address) between 20 and 2000),
  -- What only this browser can decrypt with. Empty for a phone.
  keys            jsonb not null default '{}' constraint notification_devices_keys check (jsonb_typeof(keys) = 'object' and length(keys::text) < 1000),
  server_key_hash bytea not null,
  -- The last day on which it was told about payments. A new device starts tomorrow.
  payments_on     date not null default public.india_today(),
  created_at      timestamptz not null default now(),
  constraint notification_devices_once unique (owner_id, address)
);

comment on table public.notification_devices is 'Browsers and phones that get notifications.';

alter table public.notification_devices enable row level security;
drop policy if exists "Agents use only their own notification devices" on public.notification_devices;
create policy "Agents use only their own notification devices" on public.notification_devices for all to authenticated
  using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));
revoke all on table public.notification_devices from public, anon, authenticated;
grant select, insert, update, delete on table public.notification_devices to authenticated;

-- WhatsApp repeats a delivery when it is not sure that it arrived. Nobody should hear of a message twice.
alter table public.messages add column if not exists announced_at timestamptz;

-- The messages of a delivery that nobody was told about yet, and the devices to tell.
create or replace function public.take_new_messages(p_webhook_id text, p_server_key text, p_ids jsonb)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  agent uuid;
  news jsonb;
begin
  select n.owner_id into agent
  from public.channel_connections n
  join public.channel_secrets s on s.connection_id = n.id
  where n.webhook_id = p_webhook_id
    and s.server_key_hash = sha256(convert_to(p_server_key, 'utf8'));
  if agent is null then
    raise exception 'There is no such connection.' using errcode = '42501';
  end if;

  with taken as (
    update public.messages m set announced_at = now()
    where m.owner_id = agent and m.external_id in (select jsonb_array_elements_text(p_ids)) and m.direction = 'in' and m.announced_at is null
    returning m.conversation_id, m.kind, m.body, m.sent_at
  )
  select jsonb_agg(jsonb_build_object(
    'conversation', t.conversation_id, 'kind', t.kind, 'body', left(t.body, 300),
    'client_name', o.client_name, 'contact_name', o.contact_name, 'contact_phone', o.contact_phone
  ) order by t.sent_at) into news
  from taken t
  join public.conversation_overview o on o.id = t.conversation_id;

  return jsonb_build_object(
    'messages', coalesce(news, '[]'),
    'devices', case when news is null then '[]' else (
      select coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'kind', d.kind, 'address', d.address, 'keys', d.keys)), '[]')
      from public.notification_devices d where d.owner_id = agent
    ) end
  );
end
$$;

-- One entry for each agent with a payment that is due today or late, once a day.
create or replace function public.take_due_payments(p_server_key text)
returns jsonb
language sql security definer
set search_path = ''
as $$
  with taken as (
    update public.notification_devices d set payments_on = public.india_today()
    where d.server_key_hash = sha256(convert_to(p_server_key, 'utf8')) and d.payments_on < public.india_today()
    returning d.*
  ),
  open_payments as (
    select p.owner_id,
      count(*) filter (where p.due_date = public.india_today()) as today,
      count(*) filter (where p.due_date < public.india_today()) as late
    from public.payments p
    where p.status = 'pending' and p.due_date <= public.india_today()
      and p.owner_id in (select t.owner_id from taken t)
    group by p.owner_id
  )
  select coalesce(jsonb_agg(jsonb_build_object('today', o.today, 'late', o.late, 'devices', (
    select jsonb_agg(jsonb_build_object('id', t.id, 'kind', t.kind, 'address', t.address, 'keys', t.keys))
    from taken t where t.owner_id = o.owner_id
  ))), '[]')
  from open_payments o
$$;

-- The device said no more, or is gone.
create or replace function public.forget_device(p_server_key text, p_id uuid)
returns void
language sql security definer
set search_path = ''
as $$
  delete from public.notification_devices d
  where d.id = p_id and d.server_key_hash = sha256(convert_to(p_server_key, 'utf8'))
$$;

revoke all on function
  public.take_new_messages(text, text, jsonb),
  public.take_due_payments(text),
  public.forget_device(text, uuid)
  from public, anon, authenticated;
grant execute on function
  public.take_new_messages(text, text, jsonb),
  public.take_due_payments(text),
  public.forget_device(text, uuid)
  to anon;

-- ==================== 016: customer IDs and client search ====================
-- PolicyDesk: customer IDs and client search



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

-- ==================== 017: service types and payments through expiry ====================
-- PolicyDesk: service types and payments through expiry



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

-- ==================== 018: send opted-in payment reminders ten days ahead ====================
-- PolicyDesk: send opted-in payment reminders ten days ahead



-- Only the server that the agent enabled can read the queue. A changed business number needs a new opt-in.
alter table public.channel_connections add column if not exists reminder_key_hash text;
alter table public.channel_connections add column if not exists reminder_number text;
alter table public.channel_connections add column if not exists automatic_reminders boolean generated always as
  (reminder_key_hash is not null and reminder_number is not distinct from external_id) stored;

-- Each group is a snapshot. The same query checks the phone, permission, amount, date and
-- recent messages before a send and before every retry. Exclude only the in-flight message.
create or replace function public.scheduled_reminders(p_key text, p_client uuid default null, p_message uuid default null)
returns setof jsonb
language sql stable security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'connection', n.id, 'webhook', n.webhook_id, 'number', n.external_id, 'account', n.account_id,
    'client', c.id, 'name', c.name, 'phone', c.whatsapp_phone,
    'payments', jsonb_agg(jsonb_build_object(
      'id', a.id, 'status', a.status, 'amount_due', a.amount_due, 'amount_paid', a.amount_paid, 'due_date', a.due_date,
      'policies', jsonb_build_object('policy_number', p.policy_number, 'billing_mode', p.billing_mode,
        'insurance_types', jsonb_build_object('name', t.name)),
      'reminder_logs', case when last_log.id is null then '[]'::jsonb else jsonb_build_array(jsonb_build_object('id', last_log.id)) end
    ) order by a.id)
  )
  from public.channel_connections n
  join public.payments a on a.owner_id = n.owner_id and a.due_date = public.india_today() + 10
  join public.policies p on p.id = a.policy_id and p.owner_id = n.owner_id
  join public.insurance_types t on t.id = p.insurance_type_id and t.owner_id = n.owner_id
  join public.clients c on c.id = p.client_id and c.owner_id = n.owner_id
  join public.client_permissions perm on perm.client_id = c.id and perm.owner_id = n.owner_id and perm.allowed
  left join lateral (
    select l.id from public.reminder_logs l where l.payment_id = a.id
      and (p_message is null or l.message_id is distinct from p_message)
    order by l.created_at desc, l.id desc limit 1
  ) last_log on true
  where n.automatic_reminders and n.reminder_key_hash = encode(sha256(convert_to(p_key, 'utf8')), 'hex')
    and (p_client is null or c.id = p_client) and c.whatsapp_phone is not null
    and a.status = 'pending' and a.amount_due > coalesce(a.amount_paid, 0) and p.status = 'active'
    and not exists (
      select 1 from public.reminder_logs l where l.payment_id = a.id and l.created_at > now() - interval '3 days'
        and (l.status is distinct from 'failed' or l.created_at >= (public.india_today()::timestamp at time zone 'Asia/Kolkata'))
        and (p_message is null or l.message_id is distinct from p_message)
    )
    and not exists (
      select 1 from public.conversations o join public.messages m on m.conversation_id = o.id
      where o.owner_id = n.owner_id and o.contact_phone = c.whatsapp_phone and m.may_mean_stop
    )
  group by n.id, c.id
  order by n.id, c.id
$$;

-- Claim the whole group atomically. The log IDs use the same sequence as a manual send.
create or replace function public.start_scheduled_reminder(p_key text, p_job jsonb, p_message uuid,
  p_body text, p_template text, p_logs jsonb) returns boolean
language plpgsql security definer
set search_path = ''
as $$
declare
  agent uuid;
  chat uuid;
begin
  select n.owner_id into agent from public.channel_connections n
  where n.id = (p_job->>'connection')::uuid and n.automatic_reminders
    and n.reminder_key_hash = encode(sha256(convert_to(p_key, 'utf8')), 'hex') for update;
  if agent is null or not exists (
    select 1 from public.scheduled_reminders(p_key, (p_job->>'client')::uuid) job where job = p_job
  ) or jsonb_array_length(p_job->'payments') is distinct from jsonb_array_length(p_logs) then
    return false;
  end if;
  insert into public.conversations (owner_id, contact_phone) values (agent, p_job->>'phone')
    on conflict (owner_id, channel, contact_phone) do update set contact_phone = excluded.contact_phone
    returning id into chat;
  insert into public.messages (id, owner_id, conversation_id, direction, kind, body, template_name, status)
    values (p_message, agent, chat, 'out', 'template', p_body, p_template, 'pending');
  insert into public.reminder_logs (id, owner_id, payment_id, message_id, destination_phone, template_name, status)
    select (p_logs->>(i::int - 1))::uuid, agent, (a->>'id')::uuid, p_message, p_job->>'phone', p_template, 'pending'
    from jsonb_array_elements(p_job->'payments') with ordinality as payments(a,i);
  return true;
exception when unique_violation then
  return false;
end
$$;

create or replace function public.finish_scheduled_reminder(p_key text, p_connection uuid, p_message uuid,
  p_status text, p_external text, p_problem text) returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  agent uuid;
begin
  select n.owner_id into agent from public.channel_connections n where n.id = p_connection
    and n.reminder_key_hash = encode(sha256(convert_to(p_key, 'utf8')), 'hex');
  if agent is null or p_status not in ('sent', 'failed', 'unsure') then return; end if;
  update public.messages m set status = p_status, external_id = coalesce(p_external, m.external_id), problem = p_problem
    where m.id = p_message and m.owner_id = agent and m.status = 'pending' and m.direction = 'out'
      and exists (select 1 from public.reminder_logs l where l.message_id = m.id);
  if p_status <> 'unsure' then
    update public.reminder_logs l set status = p_status, provider_message_id = p_external,
      sent_at = case when p_status = 'sent' then now() end, provider_response = p_problem
    where l.owner_id = agent and l.message_id = p_message and l.status = 'pending';
  end if;
end
$$;

revoke all on function public.scheduled_reminders(text, uuid, uuid),
  public.start_scheduled_reminder(text, jsonb, uuid, text, text, jsonb),
  public.finish_scheduled_reminder(text, uuid, uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.scheduled_reminders(text, uuid, uuid),
  public.start_scheduled_reminder(text, jsonb, uuid, text, text, jsonb),
  public.finish_scheduled_reminder(text, uuid, uuid, text, text, text) to anon;

commit;

-- ==================== Who can reach what now? ====================
-- Who can reach PolicyDesk's data right now?
--
-- Paste this into Supabase > SQL Editor and run it. It only reads; it changes
-- nothing. Run it before the migrations to see whether a live project is exposed,
-- and again afterwards: every line should then say PROTECTED, except
-- channel_secrets, which should say SEALED.
--
-- It lists every table and view that the data API can show, then the functions, then
-- the folders for files. Whatever is not from the migrations is listed as well, and
-- judged by the same rules.
-- An access rule counts only when its text is exactly the one from the
-- migrations, because a rule that merely looks similar can let everyone in.

with rule_text as (
  select
    '(owner_id = ( SELECT auth.uid() AS uid))' as own_rows,
    '((bucket_id = ''message-files''::text) AND ((storage.foldername(name))[1] = (( SELECT auth.uid() AS uid))::text))'
      as own_files
),
rules as (
  select
    p.schemaname, p.tablename, p.roles, p.qual,
    p.permissive = 'PERMISSIVE' and p.roles = '{authenticated}' and case
      when p.schemaname = 'storage'
        then p.cmd = 'ALL' and p.qual in (t.own_files, replace(t.own_files, 'message-files', 'policy-files')) and p.with_check = p.qual
      -- Agents may read and add permissions, and nothing else.
      when p.tablename = 'message_permissions'
        then (p.cmd = 'SELECT' and p.qual = t.own_rows) or (p.cmd = 'INSERT' and p.with_check = t.own_rows)
      -- Written by the database itself.
      when p.tablename in ('payment_history')
        then p.cmd = 'SELECT' and p.qual = t.own_rows
      else p.cmd = 'ALL' and p.qual = t.own_rows and p.with_check = t.own_rows
    end as is_expected
  from pg_policies p
  cross join rule_text t
),
-- The tables and views of the migrations.
known_tables (name) as (
  values
    ('clients'), ('insurance_types'), ('policies'), ('payments'), ('reminder_logs'),
    ('channel_connections'), ('channel_secrets'), ('conversations'), ('messages'), ('message_permissions'),
    ('conversation_overview'), ('client_permissions'), ('conversation_permissions'),
    ('payment_history'), ('imports'),
    ('insurers'), ('commission_rates'), ('commission_expected'), ('commission_received'),
    ('families'), ('policy_files'), ('removed_files'), ('notification_devices')
),
tables as (
  select
    c.relname::text as name,
    c.relname in (select k.name from known_tables k) as is_known,
    c.relkind = 'v' as is_view,
    c.reloptions && '{security_invoker=true,security_invoker=on,security_invoker=1}' as follows_rules,
    c.relrowsecurity as rules_on,
    has_table_privilege('anon', c.oid, 'select, insert, update, delete, truncate')
      or has_any_column_privilege('anon', c.oid, 'select, insert, update') as anon_allowed,
    has_table_privilege('authenticated', c.oid, 'select, insert, update, delete')
      or has_any_column_privilege('authenticated', c.oid, 'select, insert, update') as users_allowed,
    has_table_privilege('authenticated', c.oid, 'truncate')
      or (c.relname = 'message_permissions' and has_table_privilege('authenticated', c.oid, 'update, delete'))
      or (c.relname in ('payment_history') and has_table_privilege('authenticated', c.oid, 'insert, update, delete'))
      as too_much_allowed,
    r.*
  from pg_class c
  cross join lateral (
    select
      count(*) as rules,
      count(*) filter (where r.is_expected) as expected_rules,
      coalesce(bool_or(r.qual = 'true' and r.roles && '{public,anon}'), false) as rule_for_everyone,
      coalesce(bool_or(r.qual = 'true' and r.roles && '{public,authenticated}'), false) as rule_for_all_users
    from rules r
    where r.schemaname = 'public' and r.tablename = c.relname
  ) r
  where c.relnamespace = 'public'::regnamespace
    -- Also parts of tables, stored views and tables of other servers.
    and c.relkind in ('r', 'p', 'v', 'm', 'f')
),
-- The functions of the migrations: which file creates them, the types they take,
-- whether they skip the access rules with the rights of their owner, and who may
-- call them.
expected_functions (migration, name, takes, owner_expected, anon_expected, users_expected) as (
  values
    ('004', 'receive_channel_events', 'text text jsonb', true, true, false),
    ('004', 'channel_secrets_for', 'text text', true, true, true),
    ('004', 'connect_channel', 'text text text text text text text text text', true, false, true),
    ('004', 'message_pulse', 'uuid', false, false, true),
    ('004', 'whatsapp_number', 'text', false, false, true),
    ('004', 'reminder_is_wanted', 'uuid jsonb uuid timestamptz', false, false, true),
    ('004', 'start_reminder', 'uuid jsonb jsonb timestamptz', false, false, true),
    ('004', 'record_contact_permission', 'uuid bool text text timestamptz', false, false, true),
    ('004', 'answer_stop_question', 'uuid bool', false, false, true),
    ('004', 'keep_message_status', '', false, false, false),
    ('004', 'update_conversation', '', false, false, false),
    ('004', 'keep_stop', '', false, false, false),
    ('005', 'keep_payment_history', '', true, false, false),
    ('005', 'check_mark_from_before', '', false, false, false),
    ('005', 'restore_payment', 'uuid', true, false, true),
    ('005', 'payment_facts', 'jsonb', false, false, true),
    ('005', 'undo_payment_change', 'uuid jsonb', true, false, true),
    ('005', 'whatsapp_numbers', 'text', false, false, true),
    ('005', 'keep_former_phone', '', false, false, false),
    ('005', 'keep_stop_of_deleted_client', '', false, false, false),
    ('005', 'client_contents', 'uuid', false, false, true),
    ('005', 'delete_client', 'uuid jsonb', false, false, true),
    ('006', 'note_change', '', false, false, false),
    ('006', 'book_state', '', false, false, true),
    ('006', 'insert_imported', 'text jsonb uuid', false, false, true),
    ('006', 'run_import', 'uuid text text jsonb', false, false, true),
    ('006', 'work_since_import', 'uuid', false, false, true),
    ('006', 'undo_import', 'uuid jsonb', false, false, true),
    ('007', 'india_today', '', false, false, true),
    ('007', 'months_between_instalments', 'text', false, false, true),
    ('007', 'instalment_day', 'date int4 text date', false, false, true),
    ('007', 'instalments_until', 'policies', false, false, true),
    ('007', 'has_payment_near', 'uuid date', false, false, true),
    ('007', 'add_instalments', 'policies date date', false, false, true),
    ('007', 'create_instalments', 'uuid', false, false, true),
    ('007', 'missed_until', 'policies', false, false, true),
    ('007', 'add_missed_instalments', 'uuid', false, false, true),
    ('007', 'ensure_instalments', '', false, false, true),
    ('007', 'follow_policy', '', false, false, false),
    ('007', 'preview_instalments', 'jsonb', false, false, true),
    ('007', 'open_renewals', 'date date', false, false, true),
    ('008', 'category_of', 'text', false, false, true),
    ('008', 'fill_in_category', '', false, false, false),
    ('009', 'search_key', 'text', false, false, true),
    ('009', 'search_clients', 'text int4', false, false, true),
    ('010', 'is_first_year', 'policies date', false, false, true),
    ('010', 'commission_terms', 'uuid date', false, false, true),
    ('010', 'earlier_commission', 'payments', false, false, true),
    ('010', 'note_commission', 'payments bool', false, false, true),
    ('010', 'keep_commission', '', false, false, false),
    ('010', 'follow_policy_commission', '', false, false, false),
    ('010', 'preview_commission', 'jsonb', false, false, true),
    ('010', 'apply_commission_rates', 'date bool uuid', false, false, true),
    ('010', 'commission_summary', 'date date', false, false, true),
    ('010', 'commission_gaps', 'date date', false, false, true),
    ('011', 'check_family_contact', '', false, false, false),
    ('011', 'leave_family', '', false, false, false),
    ('011', 'due_list', 'date date bool', false, false, true),
    ('012', 'note_removed_file', '', false, false, false),
    ('012', 'note_added_file', '', false, false, false),
    ('015', 'take_new_messages', 'text text jsonb', true, true, false),
    ('015', 'take_due_payments', 'text', true, true, false),
    ('015', 'forget_device', 'text uuid', true, true, false),
    ('017', 'search_payments', 'text text date uuid', false, false, true),
    ('017', 'service_type_for', 'text', false, false, true),
    ('017', 'company_for', 'text', false, false, true),
    ('018', 'scheduled_reminders', 'text uuid uuid', true, true, false),
    ('018', 'start_scheduled_reminder', 'text jsonb uuid text text jsonb', true, true, false),
    ('018', 'finish_scheduled_reminder', 'text uuid uuid text text text', true, true, false)
),
functions as (
  select
    p.name,
    p.takes,
    p.prosecdef as has_owner_rights,
    coalesce('search_path=""' = any (p.proconfig), false) as is_fixed,
    has_function_privilege('anon', p.oid, 'execute') as anon_allowed,
    has_function_privilege('authenticated', p.oid, 'execute') as users_allowed,
    e.name is not null as is_known,
    e.migration,
    e.owner_expected,
    e.anon_expected,
    e.users_expected
  from (
    select f.oid, f.prosecdef, f.proconfig, f.proname::text as name, coalesce((
      select string_agg(t.typname, ' ' order by a.position)
      from unnest(f.proargtypes) with ordinality as a (type, position) join pg_type t on t.oid = a.type
    ), '') as takes
    from pg_proc f
    where f.pronamespace = 'public'::regnamespace
  ) p
  left join expected_functions e on e.name = p.name and e.takes = p.takes
  -- Also one that only shares its name with a function of the migrations, and every other
  -- one that skips the access rules, whoever may call it.
  where p.prosecdef or p.name in (select x.name from expected_functions x)
)
select
  1 as part,
  name,
  case
    when not is_known and not anon_allowed and not users_allowed
      then 'PROTECTED: not from the migrations, and nobody reaches it from outside'
    when is_view and anon_allowed
      then 'OPEN: anyone with the public key can use this view'
    when is_view and follows_rules is not true
      then 'SHARED: this view ignores the access rules'
    when is_view and users_allowed
      then 'PROTECTED: shows only what the tables behind it allow'
    when name = 'channel_secrets' and rules_on and rules = 0 and not anon_allowed and not users_allowed
      then 'SEALED: only the web server reaches it, through its own functions'
    when name = 'channel_secrets'
      then 'OPEN: nobody should have access to this table, run migration 004 again'
    when anon_allowed and (not rules_on or rule_for_everyone)
      then 'OPEN: anyone with the public key can reach every row'
    when users_allowed and (not rules_on or rule_for_all_users)
      then 'SHARED: every signed-in user can reach every row'
    when not users_allowed or (rules_on and rules = 0)
      then 'BLOCKED: even signed-in agents see nothing'
    when rules = expected_rules and not anon_allowed and not too_much_allowed
      then 'PROTECTED: agents reach only their own rows'
    else 'CHECK: other rules or rights exist than those of the migrations, read them under Authentication > Policies'
  end as access,
  (xpath('/row/n/text()', query_to_xml(format('select count(*) as n from public.%I', name), false, true, '')))[1]::text::bigint
    as rows_in_table
from tables

union all

select
  2,
  'function ' || name || case when is_known then '' else '(' || replace(takes, ' ', ', ') || ')' end,
  case
    when not is_known and has_owner_rights
      then 'CHECK: this function is not from the migrations and skips the access rules, read it under Database > Functions'
    when not is_known
      then 'CHECK: this function is not from the migrations but has the name of one, and may be called in its place'
    when has_owner_rights and not owner_expected
      then 'CHECK: this function skips the access rules and should not, run migration ' || migration || ' again'
    when has_owner_rights and not is_fixed
      then 'CHECK: this function can be tricked, run migration ' || migration || ' again'
    when anon_allowed and not anon_expected
      then 'OPEN: anyone with the public key can call it, run migration ' || migration || ' again'
    when users_allowed and not users_expected
      then 'SHARED: signed-in users can call it and should not, run migration ' || migration || ' again'
    when (anon_expected and not anon_allowed) or (users_expected and not users_allowed)
      then 'BLOCKED: the web app cannot call it, run migration ' || migration || ' again'
    when anon_expected
      then 'PROTECTED: answers only to the key of the web server'
    when users_expected
      then 'PROTECTED: only signed-in agents can call it'
    else 'PROTECTED: only the database itself uses it'
  end,
  null
from functions

union all

select
  3,
  'files of ' || folder.belongs_to,
  case
    when to_regclass('storage.buckets') is null
      then 'CHECK: this project has no Storage, so files cannot be saved'
    when folder.is_public is null
      then 'CHECK: the folder is missing, run migration ' || folder.migration || ' again'
    when folder.is_public = 'true'
      then 'OPEN: anyone who knows an address can open the file'
    when not (select relrowsecurity from pg_class where oid = to_regclass('storage.objects'))
      then 'OPEN: the access rules for files are switched off'
    when not exists (
      select 1 from rules r
      where r.schemaname = 'storage' and r.tablename = 'objects' and r.is_expected and strpos(r.qual, '''' || folder.bucket || '''') > 0
    )
      then 'CHECK: the access rule is missing or was changed, run migration ' || folder.migration || ' again'
    -- A rule that names another folder in each of its conditions does not concern this one.
    when exists (
      select 1 from pg_policies p
      where p.schemaname = 'storage' and p.tablename = 'objects' and p.permissive = 'PERMISSIVE'
        and p.policyname <> 'Agents use only their own ' || replace(folder.bucket, '-', ' ')
        and (
          -- What it lets people see and what it lets them write are two conditions.
          select bool_or(
            c.condition !~ ('^\(*bucket_id = ''(?!' || folder.bucket || ''')[^'']*''::text\)( AND |$)') or c.condition ~ ' OR '
          )
          from unnest(array[p.qual, p.with_check]) as c (condition) where c.condition is not null
        )
    )
      then 'CHECK: another access rule for files may include these, read it under Storage > Policies'
    else 'PROTECTED: agents reach only their own folder'
  end,
  null
from (
  select f.*, case when to_regclass('storage.buckets') is not null then
    (xpath('/row/public/text()', query_to_xml(format('select public from storage.buckets where id = %L', f.bucket), false, true, '')))[1]::text
  end as is_public
  from (values ('messages', 'message-files', '004'), ('policies', 'policy-files', '012')) as f (belongs_to, bucket, migration)
  where to_regclass(case f.belongs_to when 'messages' then 'public.messages' else 'public.policy_files' end) is not null
) as folder

order by 1, 2;
