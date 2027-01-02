-- PolicyDesk: send opted-in payment reminders ten days ahead

begin;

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
