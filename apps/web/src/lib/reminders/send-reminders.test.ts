// @vitest-environment node
import { AuthRetryableFetchError } from "@supabase/supabase-js";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/reminders/send/route";
import { sendScheduledReminders } from "./scheduled";
import { createVisitorSupabaseClient } from "@/lib/supabase/visitor";
import { PATCH as enable, POST as connect } from "@/app/api/settings/whatsapp/route";
import { addDays, dayInIndia, formatDate } from "@policydesk/shared/dates";
import { ask, connectionForm, startChatApp } from "@/test/chat-app";

// The route, the rules, the queries and the database are the real ones.
// `reached` is what arrived at WhatsApp.
vi.mock("@/lib/supabase/server", () => ({ createServerSupabaseClient: async () => app.session }));
const app = await startChatApp();
afterAll(() => app.db.close());

const TEN_DAYS_AGO = addDays(dayInIndia(), -10);
const THREE_WEEKS_AGO = addDays(dayInIndia(), -21);

let ids: Record<string, string>;
let reached: { to: string; values: string[]; logged: string[] }[];
let whatsApp: () => Response;

const accepted = () => Response.json({ messages: [{ id: `wamid.${reached.length}` }] });

async function addClient(name: string, phone: string, policies: Record<string, string>) {
  const [{ id }] = await app.asA("insert into clients (name, phone) values ($1, $2) returning id", [name, phone]);
  ids[name.toLowerCase()] = id as string;
  await app.asA("insert into message_permissions (client_id, allowed, source) values ($1, true, 'form')", [id]);
  for (const [number, due] of Object.entries(policies)) {
    const [policy] = await app.asA(
      `insert into policies (client_id, insurance_type_id, policy_number)
       select $1, id, $2 from insurance_types limit 1 returning id`, [id, number]
    );
    await app.asA("insert into payments (policy_id, amount_due, due_date) values ($1, 12000, $2)", [policy.id, due]);
  }
}

const payments = async (name: string) =>
  (await app.asA("select a.id from payments a join policies p on p.id = a.policy_id where p.client_id = $1", [ids[name]])).map(({ id }) => id);

const logs = () =>
  app.asA(`select l.*, p.policy_number from reminder_logs l join payments a on a.id = l.payment_id
           join policies p on p.id = a.policy_id order by l.created_at`);

/** Presses the button on a list that shows these clients. */
async function press(...names: string[]) {
  let isDone = false;
  const response = POST(ask("POST", { clientIds: names.map((name) => ids[name]) })).finally(() => {
    isDone = true;
  });
  // Skips the waits between two tries.
  while (!isDone) {
    await vi.advanceTimersByTimeAsync(1000);
    await new Promise((resolve) => setImmediate(resolve));
  }
  return (await response).json();
}

beforeEach(async () => {
  await app.reset();
  await app.asA("delete from clients");
  await app.asA("insert into insurance_types (name) values ('Motor')");
  expect((await connect(ask("POST", connectionForm))).status).toBe(200);
  ids = { john: "00000000-0000-4000-8000-000000000404" };
  await addClient("Asha", "98765 43210", { "POL-1": TEN_DAYS_AGO, "POL-6": THREE_WEEKS_AGO });
  await addClient("Ravi", "+91 98450 12345", { "LIC-22": TEN_DAYS_AGO });
  await addClient("Meena", "9876501234", { "POL-3": TEN_DAYS_AGO });

  reached = [];
  whatsApp = accepted;
  app.whatsApp = async (request) => {
    if (!request.url.endsWith("/messages")) return app.standIn.handle(request);
    const { to, template } = await request.json();
    const recorded = await app.asA("select status from reminder_logs where destination_phone = $1", [to]);
    reached.push({
      to,
      values: template.components[0].parameters.map((parameter: { text: string }) => parameter.text),
      logged: recorded.map((log) => log.status as string)
    });
    return whatsApp();
  };
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Makes one kind of request to the database fail. */
function breakDatabase(method: string, table: string) {
  app.database = (request) =>
    request.method === method && new URL(request.url).pathname === `/rest/v1/${table}`
      ? Response.json({ message: "The database is down." }, { status: 500 })
      : undefined;
}

describe("sending reminders", () => {
  it("messages the clients who were shown and are still due, and records it", async () => {
    // Meena became due after the list was shown, and John has paid since.
    expect(await press("asha", "ravi", "john")).toEqual({ sent: 2, failed: [], skipped: 1 });

    expect(reached).toHaveLength(2);
    expect(reached).toContainEqual({
      to: "+919876543210",
      values: [
        "Asha",
        `Motor policy POL-6: ₹12,000 due ${formatDate(THREE_WEEKS_AGO)}; Motor policy POL-1: ₹12,000 due ${formatDate(TEN_DAYS_AGO)}`
      ],
      logged: ["pending", "pending"]
    });
    expect(reached).toContainEqual({
      to: "+919845012345", values: ["Ravi", `Motor policy LIC-22: ₹12,000 due ${formatDate(TEN_DAYS_AGO)}`], logged: ["pending"]
    });
    expect((await logs()).map(({ policy_number }) => policy_number).sort()).toEqual(["LIC-22", "POL-1", "POL-6"]);
    for (const log of await logs()) {
      expect(log).toMatchObject({
        template_name: "payment_reminder_detail",
        status: "sent",
        provider_message_id: expect.stringMatching(/^wamid\./),
        sent_at: expect.any(Date),
        message_id: expect.any(String)
      });
    }
  });

  it("messages nobody twice, whether pressed in two tabs at once or again later", async () => {
    const [one, two] = await Promise.all([press("asha", "ravi"), press("asha", "ravi")]);
    expect(one.sent + two.sent).toBe(2);
    expect(one.skipped + two.skipped).toBe(2);

    expect(await press("asha", "ravi")).toEqual({ sent: 0, failed: [], skipped: 2 });
    expect(reached.map((message) => message.to).sort()).toEqual(["+919845012345", "+919876543210"]);
  });

  it.each<[string, () => Response, number, RegExp]>([
    ["turns it away", () => new Response("<html>", { status: 429 }), 3, /error 429/],
    [
      "is too busy",
      () => Response.json({ error: { code: 130429, message: "(#130429) Rate limit hit" } }, { status: 429 }),
      3,
      /Too many messages/
    ],
    [
      "cannot be reached",
      () => { throw new TypeError("fetch failed", { cause: { code: "ECONNREFUSED" } }); },
      3,
      /could not be reached/
    ],
    [
      "refuses the message",
      () => Response.json({ error: { code: 132001, message: "(#132001) Template error" } }, { status: 400 }),
      1,
      /This template does not exist/
    ]
  ])("when WhatsApp %s, tries again only if that can help", async (_, answer, tries, reason) => {
    whatsApp = answer;

    expect(await press("ravi")).toEqual({
      sent: 0, failed: [{ clientName: "Ravi", reason: expect.stringMatching(reason) }], skipped: 0
    });
    expect(reached).toHaveLength(tries);
    expect(await logs()).toEqual([expect.objectContaining({ status: "failed", provider_response: expect.any(String) })]);

    // A reminder that did not go out can be sent as soon as the cause is gone.
    whatsApp = accepted;
    expect(await press("ravi")).toMatchObject({ sent: 1 });
    expect((await logs()).map((log) => log.status)).toEqual(["failed", "sent"]);
  });

  it.each<[string, () => Response]>([
    ["does not answer in time", () => { throw new DOMException("timeout", "TimeoutError"); }],
    ["loses the connection", () => { throw new TypeError("fetch failed", { cause: { code: "UND_ERR_SOCKET" } }); }],
    ["fails without an explanation", () => new Response(null, { status: 500 })],
    ["is out of order", () => new Response("<html>", { status: 503 })],
    ["fails with an error that explains nothing", () => Response.json({ error: { code: 1, message: "Unknown" } }, { status: 500 })]
  ])("does not message a client again when WhatsApp %s, because the message may have arrived", async (_, answer) => {
    whatsApp = answer;
    expect(await press("ravi")).toEqual({
      sent: 0, failed: [{ clientName: "Ravi", reason: expect.stringContaining("may still have arrived") }], skipped: 0
    });

    whatsApp = accepted;
    expect(await press("ravi")).toEqual({ sent: 0, failed: [], skipped: 1 });
    expect(reached).toHaveLength(1);
    expect(await logs()).toEqual([expect.objectContaining({ status: "pending" })]);
  });

  it("counts a message that got through on the second try as sent", async () => {
    const answers = [() => new Response(null, { status: 429 }), accepted];
    whatsApp = () => answers.shift()!();

    expect(await press("ravi")).toEqual({ sent: 1, failed: [], skipped: 0 });
    expect(reached).toHaveLength(2);
  });

  it("sends nothing that cannot be recorded, and sends it once the database is back", async () => {
    app.database = (request) =>
      /start_reminder|reminder_logs/.test(request.url) && request.method === "POST" || request.method === "DELETE"
        ? Response.json({ message: "The database is down." }, { status: 500 })
        : undefined;

    expect(await press("ravi")).toEqual({
      sent: 0, failed: [{ clientName: "Ravi", reason: expect.stringContaining("The database is down.") }], skipped: 0
    });
    expect(reached).toEqual([]);

    app.database = null;
    expect(await press("ravi")).toMatchObject({ sent: 1 });
  });

  it("writes down the message and its log entries together or not at all", async () => {
    const [{ id }] = await app.asA("insert into conversations (contact_phone) values ('+911') returning id");
    const message = "00000000-0000-4000-8000-00000000000a";
    await expect(app.asA("select start_reminder($1, $2, $3, now())", [
      ids.ravi,
      { id: message, conversation_id: id, body: "Hi", template_name: "t" },
      JSON.stringify([{ id: "not an id", payment_id: (await payments("ravi"))[0] }])
    ])).rejects.toThrow("invalid input syntax");
    expect(await app.asA("select id from messages where id = $1", [message])).toEqual([]);
  });

  it("leaves out clients who say stop, pay or get another message while the run goes on", async () => {
    const more = ["Bina", "Dev", "Ela", "Fay", "Gul", "Hari", "Isha", "Jai", "Kavi", "Lata", "Mani"];
    for (const [i, name] of more.entries()) await addClient(name, `98760000${10 + i}`, { [`X-${i}`]: addDays(TEN_DAYS_AGO, i + 1) });
    // Ten go out at a time, so these three are in the second round.
    const [stopped, paid, written] = ["kavi", "lata", "mani"];
    whatsApp = accepted;
    const answer = app.whatsApp!;
    let isFirst = true;
    app.whatsApp = async (request) => {
      if (request.url.endsWith("/messages") && isFirst) {
        isFirst = false;
        await app.asA("insert into message_permissions (client_id, allowed, source) values ($1, false, 'client_message')", [ids[stopped]]);
        await app.asA("update payments set status = 'paid', amount_paid = 1, paid_on = now() where id = $1", await payments(paid));
        await app.asA("insert into reminder_logs (payment_id, status) values ($1, 'sent')", await payments(written));
      }
      return answer(request);
    };
    expect(await press("asha", "ravi", ...more.map((name) => name.toLowerCase()))).toEqual({ sent: 10, failed: [], skipped: 3 });
    const phones = await app.asA("select whatsapp_phone from clients where id = any ($1)", [[ids[stopped], ids[paid], ids[written]]]);
    for (const { whatsapp_phone } of phones) expect(reached.map(({ to }) => to)).not.toContain(whatsapp_phone);
    expect(await app.asA("select id from messages")).toHaveLength(10);
  });

  it("does not try again after a stop", async () => {
    whatsApp = () => Response.json({ error: { code: 130429 } }, { status: 429 });
    const answer = app.whatsApp!;
    app.whatsApp = async (request) => {
      const reply = await answer(request);
      if (request.url.endsWith("/messages")) {
        await app.asA("insert into message_permissions (client_id, allowed, source) values ($1, false, 'client_message')", [ids.ravi]);
      }
      return reply;
    };
    expect(await press("ravi")).toMatchObject({ sent: 0, failed: [{ clientName: "Ravi" }] });
    expect(reached).toHaveLength(1);
  });

  it("does not message a client again when the result could not be recorded", async () => {
    breakDatabase("PATCH", "reminder_logs");
    expect(await press("ravi")).toMatchObject({ sent: 1 });

    app.database = null;
    expect(await press("ravi")).toMatchObject({ sent: 0, skipped: 1 });
    expect(reached).toHaveLength(1);
  });

  it("finds clients beyond the first 1,000 payments", async () => {
    await app.asA(
      `insert into payments (policy_id, amount_due, due_date)
       select p.id, 10, $1 from policies p, generate_series(1, 1000) where p.policy_number = 'POL-1'`, [TEN_DAYS_AGO]
    );
    expect(await press("asha", "ravi", "meena")).toMatchObject({ sent: 3, skipped: 0 });
    expect(await logs()).toHaveLength(1004);
  });

  it("does not send an amount that was paid in part, or a day that was changed, after the run began", async () => {
    for (const change of ["amount_paid = 500", "due_date = due_date - 1"]) {
      const [payment] = await payments("ravi");
      // The payments have been read by the time it looks for the conversation.
      app.database = (request) => {
        if (request.url.includes("/conversations")) {
          app.database = null;
          app.asA(`update payments set ${change} where id = $1`, [payment]);
        }
        return undefined;
      };
      expect(await press("ravi")).toEqual({ sent: 0, failed: [], skipped: 1 });
    }
    expect(reached).toEqual([]);
    expect(await press("ravi")).toMatchObject({ sent: 1 });
    expect(reached[0].values[1]).toContain("11,500");
  });

  it("skips clients who said stop or were never asked", async () => {
    await app.asA("insert into message_permissions (client_id, allowed, source) values ($1, false, 'phone_call')", [ids.asha]);
    await app.admin("delete from message_permissions where client_id = $1", [ids.ravi]);
    expect(await press("asha", "ravi", "meena")).toEqual({ sent: 1, failed: [], skipped: 2 });
    expect(reached.map(({ to }) => to)).toEqual(["+919876501234"]);
  });

  it("is refused without a signed-in agent, a connected number or a list of clients", async () => {
    const list = { clientIds: [ids.ravi] };
    expect((await POST(ask("POST", {}))).status).toBe(400);

    await app.asA("delete from channel_connections");
    const notConnected = await POST(ask("POST", list));
    expect(notConnected.status).toBe(409);
    expect((await notConnected.json()).error).toMatch(/No WhatsApp Business number is connected/);

    vi.mocked(app.session.auth.getClaims).mockResolvedValue({ data: null, error: null });
    const signedOut = await POST(ask("POST", list));
    expect(signedOut.status).toBe(401);
    expect((await signedOut.json()).error).toMatch(/Sign in again/);

    const unreachable = new AuthRetryableFetchError("fetch failed", 0);
    vi.mocked(app.session.auth.getClaims).mockResolvedValue({ data: null, error: unreachable });
    const notChecked = await POST(ask("POST", list));
    expect(notChecked.status).toBe(503);
    expect((await notChecked.json()).error).toMatch(/could not reach the server/i);

    expect(reached).toEqual([]);
  });

  it("says why when the list cannot be worked out", async () => {
    breakDatabase("GET", "payments");

    expect(await press("ravi")).toEqual({ error: "Nothing was sent. The database is down." });
    expect(reached).toEqual([]);
  });
});

describe("automatic reminders", () => {
  const toggle = (automatic: boolean) => enable(ask("PATCH", { seen: connectionForm.numberId, automatic }));
  const run = () => sendScheduledReminders(createVisitorSupabaseClient());

  it("sends once, ten days ahead, for the remaining balance only, without an agent session", async () => {
    vi.useRealTimers();
    await app.asA("update payments set due_date = india_today() + 10, amount_paid = 500 where id = $1", await payments("ravi"));
    await app.asA("update payments set due_date = india_today() + 9 where id = $1", await payments("meena"));
    await app.asA("update payments set due_date = india_today() + 11 where id = $1", [(await payments("asha"))[0]]);
    await run();
    expect(reached).toEqual([]);
    expect((await toggle(true)).status).toBe(204);
    expect(await app.publicKey("select * from scheduled_reminders('wrong')")).toEqual([]);
    await Promise.all([run(), run()]);
    await run();
    expect(reached).toEqual([{
      to: "+919845012345", logged: ["pending"],
      values: ["Ravi", `Motor policy LIC-22: ₹11,500 due ${formatDate(addDays(dayInIndia(), 10))}`]
    }]);
    expect(await logs()).toMatchObject([{ status: "sent" }]);
    expect(await app.asA("select status from messages")).toEqual([{ status: "sent" }]);
  });

  it("reminds about a one-off service without calling it a policy", async () => {
    vi.useRealTimers();
    await app.asA(`insert into policies(client_id,insurance_type_id,premium_amount,due_date,billing_mode,frequency,auto_instalments)
      values ($1,service_type_for('Visa'),1250.50,india_today()+10,'once','single',true)`, [ids.ravi]);
    expect((await toggle(true)).status).toBe(204);
    await run();
    expect(reached).toHaveLength(1);
    expect(reached[0].values).toEqual(["Ravi", `Visa: ₹1,250.50 due ${formatDate(addDays(dayInIndia(), 10))}`]);
  });

  it("checks permission, payment, status and the switch at send time", async () => {
    vi.useRealTimers();
    await app.asA("update payments set due_date = india_today() + 10");
    await app.asA("update policies set status = 'inactive' where client_id = $1", [ids.ravi]);
    await app.asA("update payments set status = 'paid', paid_on = india_today(), amount_paid = amount_due where id = $1", await payments("meena"));
    expect((await toggle(true)).status).toBe(204);
    const normal = app.whatsApp!;
    app.whatsApp = async (request) => {
      if (request.url.includes("message_templates")) {
        await app.asA("insert into message_permissions(client_id, allowed, source) values ($1,false,'phone_call')", [ids.asha]);
      }
      return normal(request);
    };
    await run();
    expect(app.asked.some((path) => path.includes("message_templates"))).toBe(true);
    expect(reached).toEqual([]);
    expect(await logs()).toEqual([]);
    expect((await toggle(false)).status).toBe(204);
    await app.asA("update policies set status='active'");
    await run();
    expect(reached).toEqual([]);
  });
});
