import type { SupabaseClient } from "@supabase/supabase-js";
import { listPayments, oneLine, paymentsToMention } from "@policydesk/shared/own-message";
import { fillIn, type Template } from "@policydesk/shared/template-text";
import { openSecrets } from "@/lib/whatsapp/connection";
import { isMetaId, sendMessage } from "@/lib/whatsapp/graph";
import { serverKey } from "@/lib/whatsapp/secrets";
import { findReminderTemplate, listTemplates, templateContent, whyNotFilledIn } from "@/lib/whatsapp/templates";
import type { ReminderPayment } from "./reminder-rules";
import { nextId } from "./send-reminders";

type Job = {
  connection: string; number: string; webhook: string; account: string;
  client: string; name: string; phone: string;
  payments: (Pick<ReminderPayment, "id" | "amount_paid" | "amount_due" | "due_date" | "status"> & {
    policies: Pick<ReminderPayment["policies"], "policy_number" | "insurance_types" | "billing_mode">;
    reminder_logs: { id: string }[];
  })[];
};

async function prepare(db: SupabaseClient, job: Job) {
  if (!isMetaId(job.account) || !isMetaId(job.number)) return null;
  const secrets = await openSecrets(db, job.webhook);
  if (!secrets || secrets.numberId !== job.number) return null;
  const response = await listTemplates(secrets.accessToken, job.account);
  const template = response.ok && findReminderTemplate(response.data);
  return template ? { template, token: secrets.accessToken } : null;
}

/** Uses the public client. Only opted-in connections on this server have a matching key. */
export async function sendScheduledReminders(db: SupabaseClient) {
  const p_key = serverKey("reminders");
  const connections = new Map<string, Awaited<ReturnType<typeof prepare>>>();
  let failures = 0;
  // Sending removes rows from the queue. Read every page before claiming anything.
  const jobs: Job[] = [];
  for (;;) {
    const { data, error } = await db.rpc("scheduled_reminders", { p_key }).range(jobs.length, jobs.length + 999);
    if (error) throw error;
    jobs.push(...data);
    if (data.length < 1000) break;
  }
  for (const job of jobs) {
    try {
      if (!connections.has(job.connection)) connections.set(job.connection, await prepare(db, job));
      const access = connections.get(job.connection);
      if (!access || !await sendOne(db, p_key, job, access)) failures++;
    } catch {
      // An unanswered request may already have sent the message. Its pending log prevents a repeat.
      failures++;
    }
  }
  if (failures) console.error("Automatic payment reminders that could not be confirmed:", failures);
}

async function sendOne(db: SupabaseClient, p_key: string, job: Job, { token, template }: { token: string; template: Template }) {
  const payments = job.payments;
  // An older approved template might explicitly say "insurance payment".
  if (payments.some((p) => p.policies.billing_mode === "once") && /\binsurance\b/i.test(template.body)) return false;
  const values = [oneLine(job.name), listPayments(payments.flatMap((p) => paymentsToMention(p.policies, [p])))];
  if (whyNotFilledIn(template, values)) return false;
  const p_message = nextId("message", payments[0]);
  const { data: claimed, error } = await db.rpc("start_scheduled_reminder", {
    p_key, p_job: job, p_message, p_template: template.name, p_body: fillIn(template, values),
    p_logs: payments.map((p) => nextId("log", p))
  });
  if (error) throw error;
  if (!claimed) return true; // Changed, paid, opted out, or claimed by a concurrent run.
  const stillWanted = async () => {
    const { data, error } = await db.rpc("scheduled_reminders", { p_key, p_client: job.client, p_message });
    return !error && JSON.stringify(data?.[0]) === JSON.stringify(job);
  };
  const result = await stillWanted() ? await sendMessage(token, job.number, {
    id: p_message, to: { phone: job.phone, userId: null }, content: templateContent(template, values)
  }, stillWanted) : null;
  const { error: saveError } = await db.rpc("finish_scheduled_reminder", {
    p_key, p_connection: job.connection, p_message,
    p_status: result?.ok ? "sent" : result?.mayHaveArrived ? "unsure" : "failed",
    p_external: result?.ok ? result.data.messages?.[0]?.id ?? null : null,
    p_problem: result?.ok ? null : result?.reason ?? "The reminder changed before it could be sent."
  });
  if (saveError) throw saveError;
  return result?.ok ?? false;
}
