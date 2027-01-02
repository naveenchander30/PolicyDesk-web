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
