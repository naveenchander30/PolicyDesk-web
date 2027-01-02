// @vitest-environment node

// The routes, the queries, the database with its access rules, and a stand-in
// for WhatsApp. Only the network between them is replaced.

import { createHmac, randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DELETE as disconnect, POST as connect } from "@/app/api/settings/whatsapp/route";
import { POST as testConnection } from "@/app/api/settings/whatsapp/test/route";
import { POST as sendReminders } from "@/app/api/reminders/send/route";
import { fetchReminderPlan } from "@/lib/reminders/send-reminders";
import { linkClient } from "@/features/messages/message.queries";
import { fetchConversations, fetchMessages } from "@/features/messages/message.queries.server";
import { fetchOpenQuestions } from "@/lib/messages/own-message.server";
import { addDays, dayInIndia } from "@policydesk/shared/dates";
import { fetchCheckedConnection } from "@/lib/whatsapp/connection";
import { verifyToken } from "@/lib/whatsapp/secrets";
import { APP, ask, connectionForm, startChatApp } from "@/test/chat-app";
import { DEMO } from "../../../../demo/whatsapp";
import { DELETE as deleteConversation } from "./conversations/[id]/route";
import { POST as startConversation } from "./conversations/route";
import { GET as openFile } from "./files/[id]/route";
import { POST as saveFiles } from "./files/route";
import { PATCH as answerOwn, POST as recordOwn } from "./own/route";
import { POST as send } from "./send/route";
import { PATCH as answerStop } from "./stop/route";
import { GET as listTemplates } from "./templates/route";

vi.mock("@/lib/supabase/server", () => ({ createServerSupabaseClient: async () => app.session }));
vi.mock("@/lib/supabase/browser", () => ({ createBrowserSupabaseClient: () => app.session }));
const app = await startChatApp();
afterAll(() => app.db.close());

const ASHA = "919876543210";
const PDF = Buffer.from("%PDF-1.4 test");
const HOUR = 60 * 60 * 1000;
const of = (id: string) => ({ params: Promise.resolve({ id }) });

let asha: string;

beforeEach(async () => {
  asha = await app.reset();
});

afterEach(async () => {
  await app.standIn.settled();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function setUp() {
  expect((await connect(ask("POST", connectionForm))).status).toBe(200);
  const [{ webhook_id }] = await app.asA("select webhook_id from channel_connections");
  const address = `${APP}/api/webhooks/whatsapp/${webhook_id}`;
  expect(await app.standIn.setWebhook(address, verifyToken(webhook_id as string))).toBe(true);
  return { address, webhookId: webhook_id as string };
}

const talks = () => app.asA("select * from conversation_overview order by last_message_at desc nulls last");
const messages = () => app.asA("select * from messages order by created_at, sent_at");
const allow = (allowed = true) =>
  app.asA(
    "insert into message_permissions (client_id, allowed, source, recorded_at) values ($1, $2, 'in_person', now() - interval '1 hour')",
    [asha, allowed]
  );

/** Asha writes, and her conversation is returned. */
async function ashaWrites(facts: object = {}) {
  await app.standIn.writeAs({ from: ASHA, name: "Asha", text: "Hello", ...facts });
  return (await talks())[0].id as string;
}

async function reply(conversationId: string, content: object, id: string = randomUUID()) {
  const response = await send(ask("POST", { id, conversationId, ...content }));
  return { status: response.status, body: await response.json() };
}

const reminderTemplate = (values: string[]) => ({ template: { name: "payment_reminder_detail", language: "en", values } });

describe("connecting a number", () => {
  it("checks everything with WhatsApp and keeps the secrets unreadable", async () => {
    const response = await connect(ask("POST", connectionForm));
    const text = await response.text();
    expect(JSON.parse(text)).toEqual({ name: "Demo Insurance", number: DEMO.phone, quality: "GREEN", warnings: [] });
    expect(text).not.toContain(DEMO.accessToken);
    expect(app.asked).toContain(`POST /v27.0/${DEMO.accountId}/subscribed_apps`);

    const { rows } = await app.db.query("select * from channel_secrets");
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain(DEMO.accessToken);
    expect(JSON.stringify(rows)).not.toContain(DEMO.appSecret);
  });

  it.each([
    [{ numberId: "+91 00000 00001" }, /only digits/],
    [{ accountId: `${DEMO.accountId}/x` }, /only digits/],
    [{ accessToken: "wrong-token-that-is-long-enough" }, /refused the access token/],
    [{ appSecret: "short" }, /32 characters/],
    [{ numberId: "999999999999999" }, /no number with this phone number ID/],
    [{ accessToken: "" }, /Enter the access token/]
  ])("saves nothing with %j", async (change, reason) => {
    const response = await connect(ask("POST", { ...connectionForm, ...change }));
    expect(response.status).toBe(422);
    expect((await response.json()).error).toMatch(reason);
    expect(await app.asA("select id from channel_connections")).toEqual([]);
  });

  it("needs the server's secret key", async () => {
    vi.stubEnv("POLICYDESK_SECRET_KEY", "");
    expect((await (await connect(ask("POST", connectionForm))).json()).error).toMatch(/POLICYDESK_SECRET_KEY/);
    expect(app.asked).toEqual([]);
  });

  describe("a number that is not registered yet", () => {
    const save = async (change: object) => {
      const response = await connect(ask("POST", { ...connectionForm, ...change }));
      return { status: response.status, body: await response.json() };
    };
    const registrations = () => app.asked.filter((request) => request.endsWith("/register")).length;
    beforeEach(() => { app.standIn.number.status = "PENDING"; });

    it("is registered with the PIN when it is connected, and only then", async () => {
      expect((await save({})).body.error).toMatch(/Enter a PIN of 6 digits/);
      expect((await save({ pin: "12a456" })).body.error).toMatch(/6 digits/);
      expect(await app.asA("select id from channel_connections")).toEqual([]);

      expect(await save({ pin: "123456" })).toMatchObject({ status: 200, body: { warnings: [] } });
      expect(app.standIn.number).toEqual({ status: "CONNECTED", pin: "123456" });
      expect(JSON.stringify(await app.asA("select * from channel_connections"))).not.toContain("123456");
      // Meta allows only 10 registrations in 72 hours.
      await save({ pin: "654321" });
      expect(registrations()).toBe(1);
    });

    it("needs its old PIN when it has one", async () => {
      app.standIn.number.pin = "111111";
      expect(await save({ pin: "123456" })).toMatchObject({ status: 422, body: { error: expect.stringMatching(/not the PIN of the number/) } });
      expect((await save({ pin: "111111" })).status).toBe(200);
    });

    it("is pointed out when it loses its registration or gets another status", async () => {
      app.standIn.number.status = "CONNECTED";
      await save({});
      const problem = async () => (await app.asA("select problem from channel_connections"))[0].problem;
      app.standIn.number.status = "DISCONNECTED";
      expect((await (await testConnection(ask("POST"))).json()).warnings).toEqual([expect.stringMatching(/not registered .* Enter a PIN/)]);
      expect(await problem()).toMatch(/not registered/);
      app.standIn.number.status = "RESTRICTED";
      expect((await save({})).body.warnings).toEqual([expect.stringMatching(/"RESTRICTED" instead of "connected"/)]);
      expect(await problem()).toMatch(/RESTRICTED/);
      app.standIn.number.status = "CONNECTED";
      await testConnection(ask("POST"));
      expect(await problem()).toBeNull();
    });
  });

  describe("after the server's secret key was changed", () => {
    beforeEach(async () => {
      await setUp();
      vi.stubEnv("POLICYDESK_SECRET_KEY", Buffer.alloc(32, 9).toString("base64"));
    });

    it("warns, and works again once both secrets are entered", async () => {
      expect(await fetchCheckedConnection(app.session)).toMatchObject({ problem: expect.stringMatching(/secret key has changed/), isUnreadable: true });
      expect((await app.standIn.writeAs({ from: ASHA, text: "Hi" }))!.status).not.toBe(200);
      expect((await connect(ask("POST", connectionForm))).status).toBe(200);
      expect(await fetchCheckedConnection(app.session)).toMatchObject({ problem: null, isUnreadable: false });
      expect((await app.standIn.writeAs({ from: ASHA, text: "Hi" }))!.status).toBe(200);
    });

    it.each([["accessToken"], ["appSecret"]])("does not save when %s is left empty", async (empty) => {
      const response = await connect(ask("POST", { ...connectionForm, [empty]: "" }));
      expect(response.status).toBe(422);
      expect((await response.json()).error).toMatch(/secret key has changed.*enter both again/);
      expect(await fetchCheckedConnection(app.session)).toMatchObject({ isUnreadable: true });
    });
  });

  it("keeps saved secrets and the address when only the number is saved again", async () => {
    const { webhookId } = await setUp();
    expect((await connect(ask("POST", { ...connectionForm, accessToken: "", appSecret: "" }))).status).toBe(200);
    expect(await app.asA("select webhook_id from channel_connections")).toEqual([{ webhook_id: webhookId }]);
    expect((await testConnection(ask("POST"))).status).toBe(200);
  });

  it("shows a refused token until it works again", async () => {
    await setUp();
    const problem = async () => (await app.asA("select problem from channel_connections"))[0].problem;
    app.whatsApp = async () => Response.json({ error: { code: 190, message: "Expired" } }, { status: 401 });
    expect((await testConnection(ask("POST"))).status).toBe(422);
    expect(await problem()).toMatch(/refused the access token/);
    app.whatsApp = null;
    expect((await testConnection(ask("POST"))).status).toBe(200);
    expect(await problem()).toBeNull();
  });

  it("does not replace a number that another device has connected in the meantime", async () => {
    await setUp();
    const other = await connect(ask("POST", { ...connectionForm, numberId: "4040404040", seen: "" }));
    expect(other.status).toBe(422);
    expect((await other.json()).error).toMatch(/changed on another device in the meantime/);
    // The same number again, after a lost answer.
    expect((await connect(ask("POST", { ...connectionForm, seen: "" }))).status).toBe(200);
  });

  it("links a chat only while it is linked as the page showed", async () => {
    await setUp();
    const talk = await ashaWrites();
    const [bela] = await app.asA("insert into clients (name, phone) values ('Bela', '9123456780') returning id");
    const linked = async () => (await app.asA("select client_id from conversations where id = $1", [talk]))[0].client_id;
    await app.asA("update conversations set client_id = $1 where id = $2", [bela.id, talk]);
    await expect(linkClient(talk, asha, null)).rejects.toThrow("in the meantime");
    expect(await linked()).toBe(bela.id);
    await linkClient(talk, asha, bela.id as string);
    await linkClient(talk, asha, bela.id as string);
    expect(await linked()).toBe(asha);
  });

  it("forgets the secrets but keeps conversations when disconnected", async () => {
    await setUp();
    await ashaWrites();
    expect((await disconnect(ask("DELETE"))).status).toBe(400);
    // A page that still shows an earlier number must not remove the one that has replaced it.
    expect((await disconnect(ask("DELETE", { seen: "999" }))).status).toBe(409);
    expect((await app.db.query("select * from channel_secrets")).rows).toHaveLength(1);
    expect((await disconnect(ask("DELETE", { seen: connectionForm.numberId }))).status).toBe(204);
    // Again after a lost answer.
    expect((await disconnect(ask("DELETE", { seen: connectionForm.numberId }))).status).toBe(204);
    expect((await app.db.query("select * from channel_secrets")).rows).toEqual([]);
    expect(await talks()).toHaveLength(1);
    expect((await app.standIn.writeAs({ from: ASHA, text: "Still there?" }))!.status).toBe(404);
    expect((await listTemplates(ask("GET"))).status).toBe(409);
  });
});

describe("the webhook", () => {
  it("answers Meta's check only with the right token", async () => {
    const { address } = await setUp();
    expect(await app.standIn.setWebhook(address, "wrong")).toBe(false);
    expect((await app.webhookRoute(new Request(`${APP}/api/webhooks/whatsapp/unknown`))).status).toBe(404);
    expect((await app.asA("select webhook_confirmed_at from channel_connections"))[0].webhook_confirmed_at).not.toBeNull();
  });

  const signed = (address: string, body: string, secret = DEMO.appSecret) =>
    new Request(address, {
      method: "POST",
      body,
      headers: { "x-hub-signature-256": `sha256=${createHmac("sha256", secret).update(body).digest("hex")}` }
    });
  const delivery = (value: object, numberId = DEMO.numberId) => JSON.stringify({
    object: "whatsapp_business_account",
    entry: [{ changes: [{ field: "messages", value: { metadata: { phone_number_id: numberId }, ...value } }] }]
  });
  const text = (id: string, body = "Hello") => ({ from: ASHA, id, timestamp: "1766383200", type: "text", text: { body } });

  it("refuses a wrong, missing or borrowed signature, and says so in Settings", async () => {
    const { address } = await setUp();
    const body = delivery({ messages: [text("wamid.1")] });
    for (const request of [
      signed(address, body, "f".repeat(32)),
      new Request(address, { method: "POST", body }),
      new Request(address, { method: "POST", body: `${body} `, headers: signed(address, body).headers })
    ]) {
      expect((await app.webhookRoute(request)).status).toBe(401);
    }
    expect(await messages()).toEqual([]);
    expect((await app.asA("select problem from channel_connections"))[0].problem).toMatch(/app secret/);

    expect((await app.webhookRoute(signed(address, body))).status).toBe(200);
    expect((await app.asA("select problem from channel_connections"))[0].problem).toBeNull();
  });

  it("records a repeated delivery once", async () => {
    const { address } = await setUp();
    const body = delivery({ messages: [text("wamid.1")] });
    for (let i = 0; i < 3; i++) expect((await app.webhookRoute(signed(address, body))).status).toBe(200);
    expect(await messages()).toHaveLength(1);
    expect((await talks())[0]).toMatchObject({ unread_count: 1, client_id: asha });
  });

  it("keeps two agents apart, also when both have the same app secret", async () => {
    const { address } = await setUp();
    app.signIn("b");
    expect((await connect(ask("POST", connectionForm))).status).toBe(200);
    await app.webhookRoute(signed(address, delivery({ messages: [text("wamid.1")] })));

    expect(await app.asA("select body from messages")).toHaveLength(1);
    expect(await app.asB("select body from messages")).toEqual([]);
    const [{ id }] = await talks();
    expect((await reply(id as string, { text: "Hi" })).body.error).toMatch(/does not exist/);
    expect((await deleteConversation(ask("DELETE"), of(id as string))).status).toBe(204);
    expect(await talks()).toHaveLength(1);
  });

  it("ignores news about another number", async () => {
    const { address } = await setUp();
    expect((await app.webhookRoute(signed(address, delivery({ messages: [text("wamid.1")] }, "1234567")))).status).toBe(200);
    expect(await messages()).toEqual([]);
  });

  it("records the rest when one update cannot be stored", async () => {
    const { address } = await setUp();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    // Too long for the index over these ids, however well it is compressed.
    const tooLong = Array.from({ length: 1000 }, () => randomUUID()).join("");
    const body = delivery({ messages: [text("wamid.1"), text(tooLong, "A private word"), text("wamid.2")] });
    expect((await app.webhookRoute(signed(address, body))).status).toBe(200);
    expect((await messages()).map((message) => message.external_id)).toEqual(["wamid.1", "wamid.2"]);
    expect(log.mock.calls).toEqual([[expect.stringMatching(/^1 updates .* left out/)]]);
  });

  it("records a file whose long name has an emoji at the end", async () => {
    await setUp();
    const name = `${"a".repeat(199)}😀.pdf`;
    const answer = await app.standIn.writeAs({ from: ASHA, file: { kind: "document", type: "application/pdf", name, bytes: PDF } });
    expect(answer!.status).toBe(200);
    expect((await messages())[0].media_name).toBe("a".repeat(199));
    expect((await openFile(ask("GET"), of((await messages())[0].id as string))).status).toBe(200);
  });

  it("takes 1,000 updates at once, in parts that each stay far below the 3 seconds Supabase allows", async () => {
    const { address } = await setUp();
    const parts: number[] = [];
    const handle = app.data.handle;
    vi.spyOn(app.data, "handle").mockImplementation(async (request, caller) => {
      if (request.url.endsWith("/rpc/receive_channel_events")) parts.push((await request.clone().json()).p_events.length);
      return handle(request, caller);
    });
    const all = Array.from({ length: 1000 }, (_, i) => text(`wamid.${i}`, `Message ${i}`));
    expect((await app.webhookRoute(signed(address, delivery({ messages: all })))).status).toBe(200);
    expect((await app.asA("select count(*)::int as n from messages"))[0].n).toBe(1000);
    expect(parts).toEqual(Array(10).fill(100));
  }, 30_000);

  it("refuses more than Meta ever sends, and asks for a repeat while the database is down", async () => {
    const { address } = await setUp();
    expect((await app.webhookRoute(signed(address, " ".repeat(4 * 1024 * 1024 + 1)))).status).toBe(413);

    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    app.database = () => Response.json({ message: "The database is down." }, { status: 500 });
    const body = delivery({ messages: [text("wamid.1", "A private word")] });
    expect((await app.webhookRoute(signed(address, body))).status).toBe(503);
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/private word|demo-access-token/);

    app.database = null;
    expect((await app.webhookRoute(signed(address, body))).status).toBe(200);
    expect(await messages()).toHaveLength(1);
  });
});

describe("replying", () => {
  beforeEach(async () => {
    await setUp();
  });

  it("sends a free text within 24 hours and follows what becomes of it", async () => {
    const talk = await ashaWrites();
    expect(await reply(talk, { text: " Good morning " })).toEqual({ status: 200, body: { status: "sent" } });
    await app.standIn.settled();
    expect(app.standIn.sent).toEqual([expect.objectContaining({ to: ASHA, text: "Good morning" })]);
    expect((await messages())[1]).toMatchObject({ body: "Good morning", status: "read", problem: null });
    expect((await talks())[0].needs_reply).toBe(false);
  });

  it("refuses a free text after 24 hours, and to someone who never wrote", async () => {
    const talk = await ashaWrites({ at: new Date(Date.now() - 24 * HOUR - 1000) });
    expect(await reply(talk, { text: "Hi" })).toEqual({ status: 409, body: { error: expect.stringMatching(/24 hours/) } });
    expect(app.standIn.sent).toEqual([]);
    expect(await messages()).toHaveLength(1);
  });

  it("sends a template later, but only with a recorded permission", async () => {
    const talk = await ashaWrites({ at: new Date(Date.now() - 48 * HOUR) });
    const content = reminderTemplate(["Asha", "Motor policy: ₹12,000"]);
    expect((await reply(talk, content)).body.error).toMatch(/not recorded that this client agreed/);
    await allow();
    expect((await reply(talk, content)).body).toEqual({ status: "sent" });
    const body = "Hello Asha, this is a reminder about your payment. Motor policy: ₹12,000. If you have already paid, please tell me.";
    expect(app.standIn.sent[0].text).toBe(body);
    expect((await messages())[1]).toMatchObject({ kind: "template", template_name: "payment_reminder_detail", body });
  });

  it("sends no template after STOP, until the client writes START", async () => {
    await allow();
    // WhatsApp's times have whole seconds, so these must not fall into the same one.
    await app.standIn.writeAs({ from: ASHA, text: "STOP", at: new Date(Date.now() - 60_000) });
    const talk = (await talks())[0].id as string;
    expect((await reply(talk, reminderTemplate(["Asha", "x"]))).body.error).toMatch(/asked not to be messaged/);
    await app.standIn.writeAs({ from: ASHA, text: "start" });
    expect((await reply(talk, reminderTemplate(["Asha", "x"]))).body).toEqual({ status: "sent" });
  });

  it("sends no template to a client who said STOP from another number", async () => {
    await allow();
    await app.standIn.writeAs({ from: "918888888888", name: "Asha's other phone", text: "STOP" });
    const talk = (await talks())[0].id as string;
    await linkClient(talk, asha, null);
    expect((await reply(talk, reminderTemplate(["Asha", "x"]))).body.error).toMatch(/asked not to be messaged/);
    expect(app.standIn.sent).toEqual([]);
  });

  it.each([
    ["an advertising one", { name: "festival_offer", language: "en", values: ["Asha"] }, /not approved/],
    ["one that waits for approval", { name: "not_checked_yet", language: "en", values: ["Asha"] }, /not approved/],
    ["one with an empty gap", { name: "document_request", language: "en", values: ["Asha", " "] }, /every gap/]
  ])("refuses %s", async (_, template, reason) => {
    await allow();
    expect((await reply(await ashaWrites(), { template })).body.error).toMatch(reason);
    expect(app.standIn.sent).toEqual([]);
  });

  it("asks which client it is when two have the number", async () => {
    await app.asA("insert into clients (name, phone) values ('Ravi', '+91 98765 43210')");
    const talk = await ashaWrites();
    expect((await talks())[0]).toMatchObject({ client_id: null, client_matches: 2 });
    expect((await reply(talk, reminderTemplate(["Asha", "x"]))).body.error).toMatch(/Several clients/);
  });

  it("sends once, however often the same message is asked for", async () => {
    const talk = await ashaWrites();
    const id = randomUUID();
    const answers = await Promise.all([1, 2, 3].map(() => reply(talk, { text: "Once" }, id)));
    expect(answers.map(({ body }) => body.status).sort()).toEqual(["repeated", "repeated", "sent"]);
    expect(app.standIn.sent).toHaveLength(1);
  });

  it("tells the truth about a message that is asked for again after its answer got lost", async () => {
    const talk = await ashaWrites();
    const [failed, unsure, sent] = [randomUUID(), randomUUID(), randomUUID()];
    app.whatsApp = async () => Response.json({ error: { code: 131042, message: "Billing" } }, { status: 400 });
    await reply(talk, { text: "Hi" }, failed);
    expect((await reply(talk, { text: "Hi" }, failed)).body).toEqual({ status: "failed", problem: expect.stringMatching(/payment method/) });
    app.whatsApp = async () => new Response(null, { status: 500 });
    await reply(talk, { text: "Hi" }, unsure);
    expect((await reply(talk, { text: "Hi" }, unsure)).body).toEqual({ status: "unsure", problem: expect.stringMatching(/may still have arrived/) });
    app.whatsApp = null;
    await reply(talk, { text: "Hi" }, sent);
    expect((await reply(talk, { text: "Hi" }, sent)).body).toEqual({ status: "repeated" });
    expect(app.standIn.sent).toHaveLength(1);
  });

  it("sends a message only once when WhatsApp accepts it and then fails", async () => {
    const talk = await ashaWrites();
    app.whatsApp = async (request) => {
      await app.standIn.handle(request);
      return Response.json({ error: { code: 1, message: "An unknown error occurred" } }, { status: 500 });
    };
    expect((await reply(talk, { text: "Hi" })).body.status).toBe("unsure");
    expect(app.standIn.sent).toHaveLength(1);
  });

  it("sends no template when STOP arrives while it is being prepared", async () => {
    await allow();
    const talk = await ashaWrites();
    app.whatsApp = async (request) => {
      await app.standIn.writeAs({ from: ASHA, text: "STOP" });
      return app.standIn.handle(request);
    };
    expect((await reply(talk, reminderTemplate(["Asha", "x"]))).body.error).toMatch(/asked not to be messaged/);
    expect(app.standIn.sent).toEqual([]);
  });

  it("is not sure after a lost answer, until WhatsApp reports the message", async () => {
    const talk = await ashaWrites();
    app.whatsApp = async (request) => {
      await app.standIn.handle(request);
      throw new DOMException("timeout", "TimeoutError");
    };
    const { body } = await reply(talk, { text: "Hi" });
    expect(body).toEqual({ status: "unsure", problem: expect.stringMatching(/may still have arrived/) });
    await app.standIn.settled();
    expect((await messages())[1]).toMatchObject({ status: "read", problem: null });
    expect(app.standIn.sent).toHaveLength(1);
  });

  it("says in plain words why a message did not arrive", async () => {
    await app.standIn.writeAs({ from: "919800000000", text: "Hi" });
    const talk = (await talks())[0].id as string;
    expect((await reply(talk, { text: "Hello" })).body.status).toBe("sent");
    await app.standIn.settled();
    expect((await messages())[1]).toMatchObject({ status: "failed", problem: expect.stringMatching(/may not be on WhatsApp/) });
    expect((await talks())[0].needs_reply).toBe(true);
  });

  it("sends nothing that cannot be recorded", async () => {
    const talk = await ashaWrites();
    app.database = (request) =>
      request.method === "POST" && request.url.includes("/messages") ? Response.json({ message: "Full" }, { status: 500 }) : undefined;
    expect((await reply(talk, { text: "Hi" })).body).toMatchObject({ status: "failed", problem: expect.stringMatching(/could not be recorded/) });
    expect(app.standIn.sent).toEqual([]);
  });

  it("needs a signed-in agent", async () => {
    app.signIn(null);
    expect((await reply(randomUUID(), { text: "Hi" })).status).toBe(401);
    for (const response of [
      await connect(ask("POST", connectionForm)), await disconnect(ask("DELETE")), await testConnection(ask("POST")), await listTemplates(ask("GET")),
      await saveFiles(ask("POST")), await openFile(ask("GET"), of(randomUUID())), await deleteConversation(ask("DELETE"), of(randomUUID())),
      await startConversation(ask("POST", { clientId: asha })), await recordOwn(ask("POST", {})), await answerOwn(ask("PATCH", {}))
    ]) expect(response.status).toBe(401);
  });
});

describe("a message that may mean stop", () => {
  const allowed = async () => (await app.asA("select allowed from client_permissions"))[0]?.allowed;

  beforeEach(async () => {
    await setUp();
    await allow();
    await ashaWrites({ text: "stop karo yaar ye sab" });
  });

  it.each([true, false])("is asked about, and the answer %s counts", async (stop) => {
    const [question, ...others] = await fetchOpenQuestions(app.session);
    expect(question).toEqual({ id: expect.any(String), about: "stop", name: "Asha", text: "stop karo yaar ye sab" });
    expect(others).toEqual([]);
    expect(await allowed()).toBe(true);

    app.signIn("b");
    await answerStop(ask("PATCH", { id: question.id, stop: true }));
    app.signIn("a");
    expect(await allowed()).toBe(true);

    expect((await answerStop(ask("PATCH", { id: question.id, stop }))).status).toBe(204);
    expect(await allowed()).toBe(!stop);
    expect(await fetchOpenQuestions(app.session)).toEqual([]);
  });

  it("is not asked about once the client says it clearly", async () => {
    await app.standIn.writeAs({ from: ASHA, text: "STOP" });
    await app.standIn.writeAs({ from: ASHA, text: "I said stop these things" });
    expect(await fetchOpenQuestions(app.session)).toEqual([]);
    expect(await allowed()).toBe(false);
  });
});

it("changes nothing for a request from another site", async () => {
  const from = (origin: string | null, headers = {}) =>
    new Request(APP, { method: "POST", headers: { ...(origin && { Origin: origin }), ...headers }, body: "{}" });
  for (const route of [send, recordOwn, saveFiles, startConversation, connect, testConnection, sendReminders]) {
    for (const origin of ["https://evil.test", "https://app.test.evil.test", "null", null]) {
      expect((await route(from(origin))).status).toBe(403);
    }
    expect((await route(from(APP))).status).not.toBe(403);
  }
  // Behind a proxy the site has another name than the server.
  const proxied = { host: "10.0.0.1:3000", "x-forwarded-host": "policydesk.test" };
  expect((await send(from("https://policydesk.test", proxied))).status).toBe(400);
  expect((await send(from("http://10.0.0.1:3000", proxied))).status).toBe(403);
});

describe("received files", () => {
  beforeEach(async () => {
    await setUp();
  });
  const fileId = async () => (await messages())[0].id as string;

  it("are saved privately and opened without being run", async () => {
    await ashaWrites({ text: "My RC", file: { kind: "document", type: "application/pdf", name: "../RC <b>.html", bytes: PDF } });
    expect(await (await saveFiles(ask("POST"))).json()).toEqual({ saved: 1 });
    expect([...app.data.files.keys()]).toEqual([`${app.agentA}/${await fileId()}`]);

    app.asked = [];
    const file = await openFile(ask("GET"), of(await fileId()));
    expect(Buffer.from(await file.arrayBuffer())).toEqual(PDF);
    expect(app.asked).toEqual([]);
    expect(file.headers.get("content-disposition")).toMatch(/^attachment; filename="[^"<>/]*\.pdf"/);
    expect(file.headers.get("x-content-type-options")).toBe("nosniff");
    expect(file.headers.get("content-security-policy")).toContain("sandbox");

    app.signIn("b");
    expect((await openFile(ask("GET"), of(await fileId()))).status).toBe(404);
  });

  it("are refused when they are not what they claim, or could run code", async () => {
    await ashaWrites({ file: { kind: "image", type: "image/png", bytes: Buffer.from("<script>alert(1)</script>") } });
    const wrong = await openFile(ask("GET"), of(await fileId()));
    expect(wrong.status).toBe(410);
    expect((await messages())[0].problem).toMatch(/does not open this kind/);

    await app.standIn.writeAs({ from: ASHA, file: { kind: "document", type: "text/html", bytes: Buffer.from("<h1>Hi</h1>") } });
    const [, html] = await messages();
    app.asked = [];
    expect((await openFile(ask("GET"), of(html.id as string))).status).toBe(410);
    expect(app.asked).toEqual([]);
    expect(app.data.files.size).toBe(0);
  });

  it("do not wait for older ones that cannot be fetched", async () => {
    const send = (minutesAgo: number) => app.standIn.writeAs({
      from: ASHA, at: new Date(Date.now() - minutesAgo * 60_000),
      file: { kind: "document", type: "application/pdf", name: "x.pdf", bytes: PDF }
    });
    for (let i = 0; i < 21; i++) await send(60 - i);
    const all = await app.asA("select media_id from messages order by sent_at");
    const [tooLarge, broken] = [all.slice(0, 10), all.slice(10, 20)].map((part) => part.map(({ media_id }) => `/${media_id}`));
    app.whatsApp = async (request) => {
      const { pathname } = new URL(request.url);
      if (tooLarge.some((id) => pathname.endsWith(id))) return Response.json({ url: "http://localhost:3200/v27.0/file/x", file_size: 5e7 });
      if (broken.some((id) => pathname.endsWith(id))) return Response.json({ error: { code: 131000 } }, { status: 500 });
      return app.standIn.handle(request);
    };
    const saved = [];
    for (let i = 0; i < 3; i++) saved.push((await (await saveFiles(ask("POST"))).json()).saved);
    expect(saved).toEqual([0, 0, 1]);

    const states = await app.asA("select problem, count(*)::int as n from messages where not file_saved group by 1 order by 1");
    expect(states).toEqual([{ problem: expect.stringMatching(/larger than 16 MB/), n: 10 }, { problem: null, n: 10 }]);
    // Those that only failed for now are saved as soon as WhatsApp has them again.
    app.whatsApp = null;
    expect(await (await saveFiles(ask("POST"))).json()).toEqual({ saved: 10 });
  });

  it("can still be opened when there is no Storage", async () => {
    await ashaWrites({ file: { kind: "document", type: "application/pdf", bytes: PDF } });
    app.database = (request) => (request.url.includes("/storage/") ? Response.json({ message: "No Storage" }, { status: 404 }) : undefined);
    expect(await (await saveFiles(ask("POST"))).json()).toEqual({ saved: 0 });
    expect((await openFile(ask("GET"), of(await fileId()))).status).toBe(200);
  });

  it("go away with their conversation, and the permission stays", async () => {
    const talk = await ashaWrites({ file: { kind: "document", type: "application/pdf", bytes: PDF } });
    await app.standIn.writeAs({ from: ASHA, text: "Stop" });
    await saveFiles(ask("POST"));
    expect((await deleteConversation(ask("DELETE"), of(talk))).status).toBe(204);
    expect(app.data.files.size).toBe(0);
    expect(await messages()).toEqual([]);
    expect(await app.asA("select allowed from client_permissions")).toEqual([{ allowed: false }]);
  });
});

describe("messages from the agent's own WhatsApp", () => {
  async function addPayment() {
    const [{ id: type }] = await app.asA("insert into insurance_types (name) values ('Motor') returning id");
    const [{ id: policy }] = await app.asA(
      "insert into policies (client_id, insurance_type_id, policy_number) values ($1, $2, 'POL-1') returning id", [asha, type]
    );
    const [{ id }] = await app.asA(
      "insert into payments (policy_id, amount_due, due_date) values ($1, 12000, $2) returning id", [policy, addDays(dayInIndia(), -1)]
    );
    return id as string;
  }
  const logs = () => app.asA("select status, payment_id, template_name from reminder_logs");

  it("pause the reminder when they were sent, and not when they were not", async () => {
    await allow();
    const payment = await addPayment();
    const due = async () => (await fetchReminderPlan(app.session)).due.length;
    expect(await due()).toBe(1);

    for (const sent of [false, true]) {
      const id = randomUUID();
      const message = { id, clientId: asha, text: "Hello Asha", paymentIds: [payment] };
      expect((await recordOwn(ask("POST", message))).status).toBe(204);
      expect((await recordOwn(ask("POST", message))).status).toBe(204);
      expect(await logs()).toHaveLength(1);
      expect(await due()).toBe(0);
      expect((await answerOwn(ask("PATCH", { id, sent }))).status).toBe(204);
      expect(await logs()).toEqual(sent ? [{ status: "sent", payment_id: payment, template_name: null }] : []);
      expect(await due()).toBe(sent ? 0 : 1);
    }
    expect((await messages()).map(({ status }) => status)).toEqual(["reported"]);
    expect(app.asked).toEqual([]);
  });

  it("leave no question that cannot be answered when their conversation is deleted", async () => {
    await allow();
    const payment = await addPayment();
    await recordOwn(ask("POST", { id: randomUUID(), clientId: asha, text: "Hello", paymentIds: [payment] }));
    const reason = async () => (await fetchReminderPlan(app.session)).leftOut[0].reason;
    expect(await reason()).toMatch(/Say at the top of the page/);
    await deleteConversation(ask("DELETE"), of((await talks())[0].id as string));
    // It may have been sent, so the client still gets their 3 days.
    expect(await reason()).toMatch(/not certain that it was sent. The next one can go out 3 days later/);
  });

  it("are refused for a client who said stop, and for another agent's client", async () => {
    await allow(false);
    const message = { id: randomUUID(), clientId: asha, text: "Hi", paymentIds: [] };
    expect((await recordOwn(ask("POST", message))).status).toBe(409);
    app.signIn("b");
    expect((await (await recordOwn(ask("POST", message))).json()).error).toMatch(/does not exist/);
    expect(await messages()).toEqual([]);
  });

  it("share the log with reminders from the connected number", async () => {
    await setUp();
    await allow();
    const payment = await addPayment();
    const run = await (await sendReminders(ask("POST", { clientIds: [asha] }))).json();
    expect(run).toEqual({ sent: 1, failed: [], skipped: 0 });
    await app.standIn.settled();
    expect(app.standIn.sent[0].text).toContain("Motor policy POL-1: ₹12,000 due");
    expect(await logs()).toEqual([{ status: "sent", payment_id: payment, template_name: "payment_reminder_detail" }]);
    expect((await messages())[0]).toMatchObject({ status: "read", kind: "template" });
    expect(await (await sendReminders(ask("POST", { clientIds: [asha] }))).json()).toEqual({ sent: 0, failed: [], skipped: 1 });
  });

  it("remind nobody who said STOP before their number was changed", async () => {
    await setUp();
    await allow();
    await addPayment();
    await app.standIn.writeAs({ from: ASHA, text: "STOP" });
    await app.asA("update clients set phone = '88888 88888'");
    expect(await (await sendReminders(ask("POST", { clientIds: [asha] }))).json()).toEqual({ sent: 0, failed: [], skipped: 1 });
    expect(app.standIn.sent).toEqual([]);
  });

  it("let the client be reminded again when a reminder did not arrive", async () => {
    await setUp();
    await allow();
    await addPayment();
    await app.asA("update clients set phone = '98000 00000' where id = $1", [asha]);
    await sendReminders(ask("POST", { clientIds: [asha] }));
    await app.standIn.settled();
    expect((await logs())[0].status).toBe("failed");
    expect((await fetchReminderPlan(app.session)).due).toHaveLength(1);
  });
});

it("starts one conversation per client", async () => {
  const start = async () => (await (await startConversation(ask("POST", { clientId: asha }))).json()).id;
  const id = await start();
  expect(await start()).toBe(id);
  expect(await talks()).toHaveLength(1);
});

describe("the conversation list", () => {
  beforeEach(async () => {
    await setUp();
    await ashaWrites();
    await app.standIn.writeAs({ from: "447911123456", name: "O'Neil, \"Jo\" (UK)", text: "Hi", at: new Date(Date.now() - HOUR) });
  });
  const find = async (search: string, needsReply = false) =>
    (await fetchConversations({ search, needsReply, limit: 50 })).conversations.map((talk) => talk.client_name ?? talk.contact_name);
  const JO = "O'Neil, \"Jo\" (UK)";

  it.each([
    ["", ["Asha", JO]],
    ["ash", ["Asha"]],
    ["98765 43210", ["Asha"]],
    ["+91 98765-43210", ["Asha"]],
    ["o'neil, ", [JO]],
    ["(UK)", [JO]],
    ["7911", [JO]],
    ["%", ["Asha", JO]],
    ["a),id.not.is.null", []],
    ['x",client_name.ilike."*', []],
    ["\\", ["Asha", JO]]
  ])("finds the right people for %j", async (search, names) => {
    expect(await find(search)).toEqual(names);
  });

  it("can show only who waits for a reply, and never another agent's", async () => {
    await reply((await talks())[0].id as string, { text: "Hi" });
    expect(await find("", true)).toEqual([JO]);
    app.signIn("b");
    expect(await find("")).toEqual([]);
  });

  it("gives the latest messages, oldest first", async () => {
    const id = (await talks())[0].id as string;
    await app.standIn.writeAs({ from: ASHA, text: "Older", at: new Date(Date.now() - 2 * HOUR) });
    const { messages: shown, total } = await fetchMessages(id, 1);
    expect(shown.map(({ body }) => body)).toEqual(["Hello"]);
    expect(total).toBe(2);
    expect((await fetchMessages(id, 50)).messages.map(({ body }) => body)).toEqual(["Older", "Hello"]);
  });
});
