// A stand-in for WhatsApp's Cloud API, to try PolicyDesk without Meta:
//
//   npm run demo:whatsapp
//
// It answers the same requests, keeps Meta's 24-hour rule, and delivers signed
// webhooks. Its page plays Meta's dashboard and the clients' phones. Nothing
// leaves this computer. The tests use it too.

import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:http";

export const DEMO = {
  numberId: "100200300400500",
  accountId: "500400300200100",
  accessToken: "demo-access-token-of-the-stand-in",
  appSecret: "0123456789abcdef0123456789abcdef",
  phone: "+91 00000 00001"
};

/** A number that ends like this is not on WhatsApp. */
const NOT_ON_WHATSAPP = "0000";
const DAY_MS = 24 * 60 * 60 * 1000;

const PICTURE = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64"
);

const template = (name: string, category: string, body: string, status = "APPROVED") => ({
  name, language: "en", category, status, components: [{ type: "BODY", text: body }]
});

const TEMPLATES = [
  template(
    "payment_reminder_detail",
    "UTILITY",
    "Hello {{1}}, this is a reminder about your payment. {{2}}. If you have already paid, please tell me."
  ),
  template("document_request", "UTILITY", "Hello {{1}}, please send me your {{2}} for your policy. Thank you."),
  template("festival_offer", "MARKETING", "Hello {{1}}, here is our festival offer."),
  template("not_checked_yet", "UTILITY", "Hello {{1}}, this is still being checked.", "PENDING")
];

export type ClientMessage = {
  /** Digits only, as Meta writes them. */
  from: string;
  name?: string;
  text?: string;
  file?: { kind: "image" | "document" | "audio"; type: string; name?: string; bytes: Uint8Array };
  at?: Date;
};

export type Sent = { to: string; text: string; ref: string | null; id: string; status: string };

type Options = {
  /** Where the stand-in itself is reached. */
  url: string;
  /** The time between "sent", "delivered" and "read". */
  delayMs?: number;
  /** A new number has to be registered with a PIN before it works. */
  isNew?: boolean;
  /** How webhooks are delivered. */
  send?: (request: Request) => Promise<Response>;
};

export function createStandIn({ url, delayMs = 1000, isNew = false, send = fetch }: Options) {
  let webhook = "";
  const number = { status: isNew ? "PENDING" : "CONNECTED", pin: null as string | null };
  const sent: Sent[] = [];
  const files = new Map<string, { type: string; bytes: Uint8Array }>();
  const lastWrote = new Map<string, number>();
  const running = new Set<Promise<unknown>>();

  const json = (body: object, status = 200) => Response.json(body, { status });
  const refuse = (code: number, details: string, status = 400) =>
    json({ error: { message: `(#${code}) ${details}`, code, error_data: { details } } }, status);

  /** Keeps track of work that goes on after the answer, so that settled() can wait for it. */
  function later(work: Promise<unknown>) {
    const tracked = work.catch((error) => console.error("The webhook was not delivered:", String(error))).finally(() => running.delete(tracked));
    running.add(tracked);
  }

  /** Sends one signed delivery. Meta would repeat it when it is refused. */
  async function deliver(value: object): Promise<Response | null> {
    if (!webhook) return null;
    const body = JSON.stringify({
      object: "whatsapp_business_account",
      entry: [{
        id: DEMO.accountId,
        changes: [{
          field: "messages",
          value: {
            messaging_product: "whatsapp",
            metadata: { display_phone_number: DEMO.phone.replace(/\D/g, ""), phone_number_id: DEMO.numberId },
            ...value
          }
        }]
      }]
    });
    return send(new Request(webhook, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Hub-Signature-256": `sha256=${createHmac("sha256", DEMO.appSecret).update(body).digest("hex")}`
      },
      body
    }));
  }

  async function reportStatuses(message: Sent, problem: { code: number; message: string } | null) {
    for (const status of problem ? ["failed"] : ["sent", "delivered", "read"]) {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      message.status = status;
      await deliver({
        statuses: [{
          id: message.id, recipient_id: message.to, status, timestamp: String(Math.floor(Date.now() / 1000)),
          ...(message.ref && { biz_opaque_callback_data: message.ref }),
          ...(problem && { errors: [problem] })
        }]
      });
    }
  }

  function acceptMessage(message: {
    to?: string;
    type?: string;
    text?: { body?: string };
    template?: { name?: string; language?: { code?: string }; components?: { parameters?: { text?: string }[] }[] };
    biz_opaque_callback_data?: string;
  }): Response {
    const to = message.to?.replace(/\D/g, "");
    if (!to) return refuse(100, "The parameter to is required.");

    let text = message.text?.body ?? "";
    if (message.type === "template") {
      const found = TEMPLATES.find(({ name, language, status }) =>
        name === message.template?.name && language === message.template?.language?.code && status === "APPROVED");
      if (!found) return refuse(132001, "The template does not exist in this language.", 404);
      const values = message.template?.components?.[0]?.parameters ?? [];
      const body = found.components[0].text;
      if (values.length !== new Set(body.match(/\{\{\d+\}\}/g)).size) return refuse(132000, "Wrong number of parameters.");
      text = body.replace(/\{\{(\d+)\}\}/g, (_, i) => values[i - 1].text ?? "");
    } else if (!text) {
      return refuse(100, "The parameter text is required.");
    }

    const entry = { to, text, ref: message.biz_opaque_callback_data ?? null, id: `wamid.${randomBytes(12).toString("hex")}`, status: "accepted" };
    sent.push(entry);
    const isOpen = Date.now() - (lastWrote.get(to) ?? 0) < DAY_MS;
    // Meta accepts these, and reports the problem afterwards.
    const problem = to.endsWith(NOT_ON_WHATSAPP)
      ? { code: 131026, message: "Message undeliverable" }
      : message.type !== "template" && !isOpen
        ? { code: 131047, message: "Re-engagement message" }
        : null;
    later(reportStatuses(entry, problem));
    return json({ messaging_product: "whatsapp", contacts: [{ input: message.to, wa_id: to }], messages: [{ id: entry.id }] });
  }

  /** Lets a client write to the business number. */
  function writeAs({ from, name, text, file, at = new Date() }: ClientMessage): Promise<Response | null> {
    lastWrote.set(from, Math.max(lastWrote.get(from) ?? 0, at.getTime()));
    let content: object = { type: "text", text: { body: text ?? "" } };
    if (file) {
      const id = String(files.size + 1).padStart(15, "7");
      files.set(id, file);
      content = {
        type: file.kind,
        [file.kind]: { id, mime_type: file.type, ...(text && { caption: text }), ...(file.name && { filename: file.name }) }
      };
    }
    return deliver({
      contacts: [{ wa_id: from, profile: { name: name ?? from } }],
      messages: [{ from, id: `wamid.${randomUUID()}`, timestamp: String(Math.floor(at.getTime() / 1000)), ...content }]
    });
  }

  /** Does what Meta does when the address is entered in its dashboard. */
  async function setWebhook(address: string, verifyToken: string): Promise<boolean> {
    const challenge = randomBytes(8).toString("hex");
    const check = new URL(address);
    check.search = String(new URLSearchParams({
      "hub.mode": "subscribe", "hub.verify_token": verifyToken, "hub.challenge": challenge
    }));
    const answer = await send(new Request(check));
    const isRight = answer.ok && (await answer.text()) === challenge;
    if (isRight) webhook = address;
    return isRight;
  }

  async function handle(request: Request): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (!/^\/v\d/.test(pathname)) return showPage(request, pathname);

    if (request.headers.get("Authorization") !== `Bearer ${DEMO.accessToken}`) {
      return refuse(190, "Invalid OAuth access token.", 401);
    }
    const path = pathname.split("/").slice(2).join("/");
    if (path.startsWith("file/")) {
      const file = files.get(path.slice(5));
      return file ? new Response(new Uint8Array(file.bytes), { headers: { "Content-Type": file.type } }) : new Response(null, { status: 404 });
    }

    switch (`${request.method} ${path}`) {
      case `GET ${DEMO.accountId}/phone_numbers`:
        return json({ data: [{ id: DEMO.numberId, verified_name: "Demo Insurance", display_phone_number: DEMO.phone, quality_rating: "GREEN", status: number.status }] });
      case `POST ${DEMO.accountId}/subscribed_apps`:
        return json({ success: true });
      case `GET ${DEMO.accountId}/message_templates`:
        return json({ data: TEMPLATES });
      case `POST ${DEMO.numberId}/register`: {
        const { pin } = await request.json();
        if (!/^\d{6}$/.test(pin)) return refuse(100, "The parameter pin is not valid.");
        if (number.pin && pin !== number.pin) return refuse(133005, "Two-step verification PIN mismatch.");
        Object.assign(number, { pin, status: "CONNECTED" });
        return json({ success: true });
      }
      case `POST ${DEMO.numberId}/messages`:
        if (number.status !== "CONNECTED") return refuse(133010, "Phone number not registered.");
        return acceptMessage(await request.json());
    }

    const file = files.get(path);
    if (file) return json({ id: path, url: `${url}/v27.0/file/${path}`, mime_type: file.type, file_size: file.bytes.length });
    return refuse(100, "Unsupported request. The object does not exist or the token has no permission for it.");
  }

  // ── The page ──

  async function showPage(request: Request, pathname: string): Promise<Response> {
    let notice = "";
    if (request.method === "POST") {
      const form = await request.formData();
      const field = (name: string) => String(form.get(name) ?? "").trim();
      try {
        notice = pathname === "/webhook"
          ? (await setWebhook(field("address"), field("token")))
            ? "The address works."
            : "PolicyDesk refused the check. Is the verify token right?"
          : await sendFromPage(field);
      } catch {
        notice = "PolicyDesk could not be reached at this address.";
      }
    }

    const messages = sent.toReversed().map(({ to, text, status }) => `<li><b>${escape(to)}</b> (${status}): ${escape(text)}</li>`);
    return new Response(
      `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>WhatsApp stand-in</title>
<style>body{font:16px/1.5 sans-serif;max-width:640px;margin:auto;padding:16px;overflow-wrap:anywhere}
label{display:block;margin:8px 0}input,select{display:block;width:100%;box-sizing:border-box;padding:8px;font:inherit}</style>
<h1>WhatsApp stand-in</h1>
<p>For trying PolicyDesk. Nothing here reaches WhatsApp.</p>
<p role="status">${escape(notice)}</p>
<h2>1. Enter this in PolicyDesk, under Settings</h2>
<ul><li>Phone number ID: <code>${DEMO.numberId}</code></li><li>WhatsApp Business account ID: <code>${DEMO.accountId}</code></li>
<li>Access token: <code>${DEMO.accessToken}</code></li><li>App secret: <code>${DEMO.appSecret}</code></li>
<li>PIN: any 6 digits. The number is new, so it has to be registered.</li></ul>
<h2>2. Enter what PolicyDesk then shows</h2>
<form method="post" action="/webhook">
<label>Callback URL <input name="address" type="url" required value="${escape(webhook)}"></label>
<label>Verify token <input name="token" required></label><button>Verify and save</button></form>
<h2>3. Write as a client</h2>
<form method="post" action="/write">
<label>Phone number with country code. Enter the one of a client in PolicyDesk, and the chat is linked to them.
<input name="from" required value="910000000001"></label>
<label>Name <input name="name" value="Asha"></label><label>Text <input name="text" value="Hello"></label>
<label>Attach <select name="file"><option value="">Nothing</option><option value="image">A picture</option><option value="document">A PDF</option></select></label>
<button>Send</button></form>
<h2>What clients received</h2>
<p>A number that ends in ${NOT_ON_WHATSAPP} is not on WhatsApp. <a href="/">Reload</a></p>
<ul>${messages.join("") || "<li>Nothing yet.</li>"}</ul></html>`,
      { headers: { "Content-Type": "text/html; charset=utf-8" } }
    );
  }

  async function sendFromPage(field: (name: string) => string): Promise<string> {
    if (!webhook) return "Do step 2 first.";
    const from = field("from").replace(/\D/g, "");
    if (from.length < 8) return "The phone number is not complete.";
    const kind = field("file");
    const file = kind === "image"
      ? { kind: "image" as const, type: "image/png", bytes: PICTURE }
      : kind === "document"
        ? { kind: "document" as const, type: "application/pdf", name: "Policy.pdf", bytes: Buffer.from("%PDF-1.4\n%%EOF\n") }
        : undefined;
    const answer = await writeAs({ from, name: field("name"), text: field("text"), file });
    return answer?.ok ? "Sent." : `PolicyDesk refused the message (${answer?.status}).`;
  }

  /** Waits until every status was reported. */
  async function settled() {
    while (running.size > 0) await Promise.all(running);
  }

  return { handle, writeAs, deliver, setWebhook, settled, sent, number, address: () => webhook };
}

const escape = (text: string) => text.replace(/[&<>"]/g, (mark) => `&#${mark.charCodeAt(0)};`);

/** Starts the stand-in on this computer only. */
export async function startStandIn(port: number, options: Omit<Options, "url"> = {}) {
  const url = `http://127.0.0.1:${port}`;
  const standIn = createStandIn({ url, ...options });
  const server = createServer(async (incoming, outgoing) => {
    const parts: Buffer[] = [];
    for await (const part of incoming) parts.push(part);
    const answer = await standIn.handle(new Request(new URL(incoming.url ?? "/", url), {
      method: incoming.method,
      headers: incoming.headers as Record<string, string>,
      body: parts.length > 0 ? new Uint8Array(Buffer.concat(parts)) : undefined
    }));
    outgoing.writeHead(answer.status, Object.fromEntries(answer.headers));
    outgoing.end(Buffer.from(await answer.arrayBuffer()));
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  return { ...standIn, url, stop: () => new Promise((resolve) => server.close(resolve)) };
}

// Only when it was started by itself. The tests load this file too.
if (/demo[\\/]whatsapp\.ts$/.test(process.argv[1] ?? "")) {
  startStandIn(Number(process.env.PORT ?? 3200), { isNew: true }).then(({ url }) => {
    console.log(`The WhatsApp stand-in is at ${url}. Start PolicyDesk with WHATSAPP_DEMO_URL=${url}`);
  });
}
