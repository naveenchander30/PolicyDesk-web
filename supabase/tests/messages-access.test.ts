// @vitest-environment node

// The real migration files in a real Postgres: what a stranger and a second
// agent can reach of the tables for messages.

import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { address, hash, message, startMessages } from "./message-project";
import { MIGRATIONS, readFile } from "./project";

const CHANGEABLE = ["messages", "conversations", "channel_connections"] as const;
const TABLES = ["message_permissions", ...CHANGEABLE] as const;
const VIEWS = ["conversation_overview", "client_permissions", "conversation_permissions"] as const;

const projects = { open: await startMessages({ open: true }), closed: await startMessages({ open: false }) };
afterAll(() => Promise.all(Object.values(projects).map(({ db }) => db.close())));

describe.each([
  ["open to everyone", projects.open],
  ["closed", projects.closed]
])("a project where new tables are %s", (_, project) => {
  const { db, runInSqlEditor, requestsAs, agentA, agentB, publicKey, asA, asB, admin, connect, deliver, sendFrom } = project;
  let asha: string;

  beforeEach(async () => {
    asha = await project.startOver();
    await connect(asA, "a");
    await connect(asB, "b");
    await deliver("a", [message({ allowed: true })]);
    await deliver("b", [message({ allowed: true })]);
  });

  it("reports the tables as protected, also after every file ran a second time", async () => {
    for (const file of MIGRATIONS) await runInSqlEditor(file);
    const [{ rows }] = await runInSqlEditor(readFile("check-access.sql"));
    const access = rows.map((row) => `${row.name}: ${String(row.access).split(":")[0]}`);
    expect(access).toHaveLength(94);
    expect(access.filter((line) => !line.endsWith(" PROTECTED"))).toEqual(["channel_secrets: SEALED"]);
  });

  const accessOf = async (name: string) =>
    (await runInSqlEditor(readFile("check-access.sql")))[0].rows.find((row) => row.name === name)?.access;

  it.each([
    // Each of these looks like the right rule, and lets everyone in.
    ["conversations", 'alter policy "Agents use only their own conversations" on conversations using (owner_id = (select auth.uid()) or true)', /^CHECK/],
    ["conversations", 'alter policy "Agents use only their own conversations" on conversations with check (owner_id = owner_id or auth.uid() is null)', /^CHECK/],
    ["message_permissions", "grant delete on message_permissions to authenticated", /^CHECK/],
    ["messages", 'create policy "More" on messages for select to authenticated using (owner_id = (select auth.uid()) or body <> \'\')', /^CHECK/],
    ["function connect_channel", "grant execute on function connect_channel to anon", /^OPEN/],
    ["function receive_channel_events", "grant execute on function receive_channel_events to authenticated", /^SHARED/],
    ["function receive_channel_events", "alter function receive_channel_events reset search_path", /^CHECK/],
    ["function message_pulse", "revoke execute on function message_pulse from authenticated", /^BLOCKED/],
    ["function peek()", "create function peek() returns bigint language sql security definer as 'select count(*) from public.messages'; grant execute on function peek to anon", /^CHECK/],
    // Nobody can call this one yet, but it is there.
    ["function peek(uuid)", "create function peek(uuid) returns bigint language sql security definer as 'select count(*) from public.messages'; revoke all on function peek from public, anon, authenticated", /^CHECK/],
    ["function peek()", "create function peek() returns trigger language plpgsql security definer as 'begin return new; end'", /^CHECK/],
    // The same name as a function of the migrations, with other types.
    ["function delete_client(text, jsonb)", "create function delete_client(text, jsonb) returns text language sql as 'select $1'", /^CHECK.*name of one/],
    ["function delete_client", "alter function delete_client security definer", /^CHECK.*should not/],
    ["old_book", "create table old_book (name text); grant select on old_book to anon", /^OPEN/],
    ["old_book", "create table old_book (name text); revoke all on old_book from anon; grant select on old_book to authenticated", /^SHARED/],
    ["old_book", "create table old_book (name text); revoke all on old_book from anon, authenticated; grant select (name) on old_book to anon", /^OPEN/],
    ["old_book", "create table old_book (name text); revoke all on old_book from anon, authenticated", /^PROTECTED/],
    ["old_book", "create materialized view old_book as select name from clients; grant select on old_book to anon", /^OPEN/],
    ["old_book", "create view old_book as select name from clients; revoke all on old_book from anon; grant select on old_book to authenticated", /^SHARED/],
    ["files of messages", "create policy \"Avatars\" on storage.objects for update to authenticated using (bucket_id = 'avatars') with check (true)", /^CHECK/],
    ["files of policies", "create policy \"Avatars\" on storage.objects for update to authenticated using (bucket_id = 'avatars') with check (bucket_id = 'policy-files')", /^CHECK/],
    ["files of messages", "update storage.buckets set public = true", /^OPEN/],
    ["files of messages", "alter policy \"Agents use only their own message files\" on storage.objects using (bucket_id = 'message-files')", /^CHECK/],
    ["files of messages", 'create policy "All files" on storage.objects for select to anon using (true)', /^CHECK/],
    ["files of messages", "create policy \"Avatars\" on storage.objects for select to anon using (bucket_id = 'avatars')", /^PROTECTED/],
    ["files of policies", "update storage.buckets set public = true", /^OPEN/],
    ["files of policies", "alter policy \"Agents use only their own policy files\" on storage.objects using (bucket_id = 'policy-files')", /^CHECK/],
    ["files of policies", "alter policy \"Agents use only their own message files\" on storage.objects using (bucket_id = 'message-files')", /^PROTECTED/],
    ["files of policies", 'create policy "All files" on storage.objects for select to anon using (true)', /^CHECK/]
  ])("reports about %s after: %s", async (name, change, expected) => {
    await db.exec("begin");
    try {
      await db.exec(`set local role project_admin; ${change}; reset role`);
      const reports = await db.exec(readFile("check-access.sql"));
      expect(reports[0].rows.find((row) => row.name === name)!.access).toMatch(expected);
    } finally {
      await db.exec("rollback");
    }
  });


  it("notices a view that ignores the rules, and secrets that can be read", async () => {
    await runInSqlEditor(
      "alter view conversation_overview reset (security_invoker); grant select on channel_secrets to authenticated"
    );
    expect(await accessOf("conversation_overview")).toMatch(/^SHARED/);
    expect(await accessOf("channel_secrets")).toMatch(/^OPEN/);
    await runInSqlEditor(MIGRATIONS[3]);
    expect(await accessOf("conversation_overview")).toMatch(/^PROTECTED/);
    expect(await accessOf("channel_secrets")).toMatch(/^SEALED/);
  });

  it.each([...TABLES, ...VIEWS, "channel_secrets"])("gives nothing from %s to the public key", async (table) => {
    await expect(publicKey(`select * from ${table}`)).rejects.toThrow("permission denied");
    // A view with a join cannot be changed by anyone.
    await expect(publicKey(`delete from ${table}`)).rejects.toThrow(/permission denied|cannot delete from view/);
  });

  it("lets agents add permissions, but never change or remove one", async () => {
    const add = "insert into message_permissions (client_id, owner_id, allowed, source) values ($1, $2, true, 'form')";
    await asA(add, [asha, agentA]);
    await expect(asB(add, [asha, agentA])).rejects.toThrow("row-level security");
    await expect(asB(add, [asha, agentB])).rejects.toThrow("foreign key");
    for (const run of [asA, asB]) {
      await expect(run("update message_permissions set allowed = true")).rejects.toThrow("permission denied");
      await expect(run("delete from message_permissions")).rejects.toThrow("permission denied");
    }
    expect(await asB("select owner_id from message_permissions")).toEqual(
      await asB("select owner_id from message_permissions where owner_id = $1", [agentB])
    );
    // Deleting a client still removes what is recorded about them.
    await asA("delete from clients where id = $1", [asha]);
    expect(await asA("select id from message_permissions where client_id = $1", [asha])).toEqual([]);
  });

  it.each(CHANGEABLE)("keeps agent A's %s from agent B", async (table) => {
    const everything = () => db.query(`select * from ${table} where owner_id = $1`, [agentA]).then((r) => r.rows);
    const before = await everything();
    expect(before.length).toBeGreaterThan(0);

    expect(await asB(`select owner_id from ${table}`)).toEqual([{ owner_id: agentB }]);
    await asB(`update ${table} set owner_id = $1`, [agentB]);
    await expect(asB(`update ${table} set owner_id = $1`, [agentA])).rejects.toThrow(/row-level security|foreign key/);
    // Leave out generated columns so this exercises the ownership rule itself.
    const [{ fields }] = await admin(`select string_agg(quote_ident(attname), ', ') as fields from pg_attribute
      where attrelid = $1::regclass and attnum > 0 and not attisdropped and attgenerated = ''`, [table]);
    await expect(
      asB(`insert into ${table} (${fields}) select ${fields} from
        (select (jsonb_populate_record(own, $1)).* from ${table} own) proposed`, [
        { id: randomUUID(), owner_id: agentA, webhook_id: randomUUID(), external_id: "other", contact_phone: "+911" }
      ])
    ).rejects.toThrow("row-level security");
    await asB(`delete from ${table}`);
    expect(await everything()).toEqual(before);
  });

  it.each(VIEWS)("shows agent B only their own rows in %s", async (view) => {
    await asB("insert into clients (name, phone) values ('Bela', '9876543210')");
    expect(await asB(`select owner_id from ${view}`)).toEqual([{ owner_id: agentB }]);
  });

  it("does not let agent B link to agent A's records", async () => {
    const [{ id: conversation }] = await asA("select id from conversations");
    const [{ id: messageOfA }] = await asA("select id from messages");
    await expect(sendFrom(asB, conversation)).rejects.toThrow("foreign key");
    await expect(asB("update conversations set client_id = $1", [asha])).rejects.toThrow("foreign key");

    const [type] = await asB("insert into insurance_types (name) values ('Motor') returning id");
    const [client] = await asB("insert into clients (name, phone) values ('Bela', '1') returning id");
    const [policy] = await asB(
      "insert into policies (client_id, insurance_type_id) values ($1, $2) returning id",
      [client.id, type.id]
    );
    const [payment] = await asB("insert into payments (policy_id) values ($1) returning id", [policy.id]);
    await expect(
      asB("insert into reminder_logs (payment_id, message_id) values ($1, $2)", [payment.id, messageOfA])
    ).rejects.toThrow("foreign key");
  });

  it("shows the stored secrets to nobody, not even their agent", async () => {
    for (const run of [asA, asB]) {
      await expect(run("select * from channel_secrets")).rejects.toThrow("permission denied");
      await expect(run("update channel_secrets set access_token = ''")).rejects.toThrow("permission denied");
    }
    const read = "select * from channel_secrets_for($1, $2)";
    expect(await asA(read, [address("a"), hash("key-a")])).toEqual([]);
    expect(await asB(read, [address("a"), "key-b"])).toEqual([]);
    expect(await publicKey(read, [address("a"), "key-a"])).toEqual([
      { external_id: "number-a", access_token: "token-a", app_secret: "secret-a" }
    ]);
  });

  it("accepts deliveries only with the key of that connection", async () => {
    const forged = [message({ id: "wamid.forged" })];
    await expect(deliver("a", forged, "key-b")).rejects.toThrow("no such connection");
    await expect(deliver("a", forged, "")).rejects.toThrow("no such connection");
    await expect(deliver("nobody", forged)).rejects.toThrow("no such connection");
    // Agents have no use for this door.
    await expect(deliver("a", forged, "key-a", asA)).rejects.toThrow("permission denied");
    await deliver("b", forged);
    expect(await asA("select external_id from messages")).toEqual([{ external_id: "wamid.1" }]);
  });

  it("needs a signed-in agent to connect a number", async () => {
    await expect(connect(publicKey, "a")).rejects.toThrow("permission denied");
    await expect(connect(requestsAs("authenticated"), "a")).rejects.toThrow("Sign in first");
  });

  it("keeps each agent's files in their own folder", async () => {
    const add = "insert into storage.objects (bucket_id, name) values ('message-files', $1)";
    await asA(add, [`${agentA}/one`]);
    await expect(asB(add, [`${agentA}/two`])).rejects.toThrow("row-level security");
    await expect(asB(add, ["loose"])).rejects.toThrow("row-level security");
    await expect(publicKey(add, [`${agentA}/two`])).rejects.toThrow("row-level security");
    expect(await asB("select name from storage.objects")).toEqual([]);
    expect(await publicKey("select name from storage.objects")).toEqual([]);
    expect(await asA("select name from storage.objects")).toEqual([{ name: `${agentA}/one` }]);
    expect(await admin("select public from storage.buckets")).toEqual([{ public: false }, { public: false }]);
  });
});
