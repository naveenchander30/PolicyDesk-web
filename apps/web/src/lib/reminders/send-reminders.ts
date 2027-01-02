import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchAllRows } from "@/lib/database";
import { errorMessage } from "@policydesk/shared/errors";
import { amountOwed } from "@policydesk/shared/payment-status";
import { conversationWith, deliver } from "@/lib/messages/send-message";
import { type Access, noteFailure, noteProblem } from "@/lib/whatsapp/connection";
import { fillIn, type Template } from "@policydesk/shared/template-text";
import { findReminderTemplate, listTemplates, REMINDER_TEMPLATE_MISSING, templateContent } from "@/lib/whatsapp/templates";
import { lastDueDay, planReminders, remindedSince, type Reminder, type ReminderPayment, type ReminderPlan } from "./reminder-rules";

const SENT_AT_ONCE = 10;

type Failure = { clientName: string; reason: string };

export type ReminderRun = {
  sent: number;
  failed: Failure[];
  /** Clients on the agent's list who no longer needed a message. */
  skipped: number;
};

export async function fetchReminderPlan(supabase: SupabaseClient): Promise<ReminderPlan> {
  const [payments, permissions] = await Promise.all([
    fetchAllRows<ReminderPayment>((from, to) =>
      supabase
        .from("payments")
        .select(
          "id, status, due_date, amount_due, amount_paid, " +
            "policies!inner(policy_number, billing_mode, status, insurance_types(name), clients(id, name, phone)), " +
            "reminder_logs(id, status, created_at, template_name, message_id)",
          { count: "exact" }
        )
        .neq("status", "paid")
        .lte("due_date", lastDueDay())
        .eq("policies.status", "active")
        .order("id")
        .range(from, to)
        .order("created_at", { referencedTable: "reminder_logs", ascending: false })
        .limit(1, { referencedTable: "reminder_logs" })
        .overrideTypes<ReminderPayment[], { merge: false }>()
    ),
    fetchAllRows<{ client_id: string; allowed: boolean }>((from, to) =>
      supabase
        .from("client_permissions")
        .select("client_id, allowed", { count: "exact" })
        .order("client_id")
        .range(from, to)
    )
  ]);

  return planReminders(payments, new Map(permissions.map(({ client_id, allowed }) => [client_id, allowed])));
}

/** Messages those of the given clients who are due a reminder at this moment. */
export async function sendReminders(
  supabase: SupabaseClient,
  access: Access,
  clientIds: string[]
): Promise<ReminderRun> {
  const templates = await listTemplates(access.accessToken, access.connection.account_id);
  if (!templates.ok) {
    await noteFailure(supabase, access, templates);
    throw new Error(templates.reason);
  }
  const template = findReminderTemplate(templates.data);
  await noteProblem(supabase, access, template ? null : REMINDER_TEMPLATE_MISSING);
  if (!template) throw new Error(REMINDER_TEMPLATE_MISSING);

  const chosen = new Set(clientIds);
  const { due } = await fetchReminderPlan(supabase);
  const reminders = due.filter((reminder) => chosen.has(reminder.clientId));

  const outcomes: ("sent" | "skipped" | Failure)[] = [];
  for (let i = 0; i < reminders.length; i += SENT_AT_ONCE) {
    const batch = reminders.slice(i, i + SENT_AT_ONCE);
    outcomes.push(...(await Promise.all(batch.map((reminder) => remind(supabase, access, template, reminder)))));
  }

  const sent = outcomes.filter((outcome) => outcome === "sent").length;
  const failed = outcomes.filter((outcome) => typeof outcome === "object");
  return { sent, failed, skipped: chosen.size - sent - failed.length };
}

async function remind(
  supabase: SupabaseClient,
  access: Access,
  template: Template,
  { clientId, clientName, phone, text, payments }: Reminder
): Promise<"sent" | "skipped" | Failure> {
  if (payments.some((p) => p.policies.billing_mode === "once") && /\binsurance\b/i.test(template.body)) {
    return { clientName, reason: "For tickets, visas and passports, use a payment template without the word insurance." };
  }
  const values = [clientName, text];
  // Two runs can overlap: a double click, or the list open in two tabs.
  // Both then work out the same ids here, and the database accepts an id only
  // once, so only one of them gets to send.
  const messageId = nextId("message", payments[0]);
  const logs = payments.map((payment) => ({
    id: nextId("log", payment),
    payment_id: payment.id,
    destination_phone: phone
  }));
  const paymentIds = payments.map(({ id }) => id);

  try {
    const draft = {
      id: messageId,
      conversationId: await conversationWith(supabase, phone),
      to: { phone, userId: null },
      kind: "template" as const,
      body: fillIn(template, values),
      templateName: template.name,
      content: templateContent(template, values)
    };
    const quietSince = remindedSince().toISOString();
    const askDatabase = async (question: string, facts: object): Promise<boolean> => {
      const { data, error } = await supabase.rpc(question, { p_client_id: clientId, p_quiet_since: quietSince, ...facts });
      if (error) throw error;
      return data === true;
    };
    const result = await deliver(supabase, access, draft, {
      // The list was made when the run began. The database looks once more whether
      // this client still wants and needs a reminder.
      record: async () => (await saysTheTruth(supabase, payments)) && askDatabase("start_reminder", {
        p_message: { id: messageId, conversation_id: draft.conversationId, body: draft.body, template_name: template.name },
        p_logs: logs
      }),
      mayStillGo: () => askDatabase("reminder_is_wanted", { p_payment_ids: paymentIds, p_message_id: messageId })
    });
    if (result.status === "repeated") return "skipped";

    // The rows stay "pending" when the message may have arrived, and also when
    // this update fails. The client is then left out for the next days instead
    // of being messaged twice. WhatsApp's news can be faster than this update,
    // so it only changes rows that are still waiting.
    if (result.status !== "unsure") {
      await supabase
        .from("reminder_logs")
        .update(
          result.status === "sent"
            ? { status: "sent", provider_message_id: result.externalId, sent_at: new Date().toISOString() }
            : { status: "failed", provider_response: result.response }
        )
        .eq("message_id", messageId)
        .eq("status", "pending");
    }
    return result.status === "sent" ? "sent" : { clientName, reason: result.problem };
  } catch (error) {
    return { clientName, reason: `Not sent, because it could not be recorded. ${errorMessage(error)}` };
  }
}

/** Whether the payments are still what the text says. One can be paid in part, or get another day, while a run goes on. */
async function saysTheTruth(supabase: SupabaseClient, payments: ReminderPayment[]): Promise<boolean> {
  const now = new Map<string, Pick<ReminderPayment, "due_date" | "status" | "amount_due" | "amount_paid">>();
  // The ids are part of the address of the request, which cannot be endless.
  for (let i = 0; i < payments.length; i += 100) {
    const { data, error } = await supabase
      .from("payments").select("id, status, due_date, amount_due, amount_paid").in("id", payments.slice(i, i + 100).map(({ id }) => id));
    if (error) throw error;
    data.forEach((row) => now.set(row.id, row));
  }
  return payments.every((seen) => {
    const row = now.get(seen.id);
    return row && row.due_date === seen.due_date && amountOwed(row) === amountOwed(seen);
  });
}

export function nextId(use: string, payment: Pick<ReminderPayment, "id"> & { reminder_logs: { id: string }[] }): string {
  const hex = createHash("sha256").update(use + payment.id + (payment.reminder_logs[0]?.id ?? "")).digest("hex");
  return hex.slice(0, 32).replace(/^(.{8})(.{4})(.{4})(.{4})/, "$1-$2-$3-$4-");
}
