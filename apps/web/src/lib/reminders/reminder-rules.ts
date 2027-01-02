import { amountOwed } from "@policydesk/shared/payment-status";
import { addDays, dayInIndia, formatDate } from "@policydesk/shared/dates";
import { whyNotAllowed } from "@/lib/messages/message-rules";
import { listPayments, oneLine, paymentsToMention, type PaymentToMention } from "@policydesk/shared/own-message";
import { whatsAppNumber } from "@/lib/phone";

const DAYS_AHEAD = 10;
const DAYS_BETWEEN_REMINDERS = 3;

/** A payment as the reminder query returns it. */
export type ReminderPayment = {
  id: string;
  status: string;
  due_date: string;
  amount_due: number | null;
  amount_paid: number | null;
  policies: {
    policy_number: string | null;
    billing_mode?: string | null;
    status: string | null;
    insurance_types: { name: string };
    clients: { id: string; name: string; phone: string };
  };
  /** The latest reminder about this payment, or nothing. */
  reminder_logs: { id: string; status: string | null; created_at: string; template_name?: string | null; message_id?: string | null }[];
};

/** One message to one client. */
export type Reminder = {
  clientId: string;
  clientName: string;
  phone: string;
  text: string;
  payments: ReminderPayment[];
  mentions: PaymentToMention[];
};

export type LeftOutClient = {
  clientId: string;
  clientName: string;
  reason: string;
  /** Set when only a recorded permission is missing. The agent can record it, or write from their own WhatsApp. */
  needsPermission?: { phone: string; mentions: PaymentToMention[] };
};

export type ReminderPlan = {
  due: Reminder[];
  leftOut: LeftOutClient[];
};

/** Payments due on this day or earlier call for a reminder. */
export function lastDueDay(now: Date = new Date()): string {
  return addDays(dayInIndia(now), DAYS_AHEAD);
}

/** A reminder after this moment is still recent. */
export function remindedSince(now: Date = new Date()): Date {
  return new Date(now.getTime() - DAYS_BETWEEN_REMINDERS * 24 * 60 * 60 * 1000);
}

/**
 * Works out who should get a reminder now, and what it says. Oldest debt first.
 * `permissions` has the latest answer of each client who gave one.
 */
export function planReminders(
  payments: ReminderPayment[],
  permissions: Map<string, boolean>,
  now: Date = new Date()
): ReminderPlan {
  const lastDay = lastDueDay(now);
  const recently = remindedSince(now).getTime();

  const byClient = new Map<string, ReminderPayment[]>();
  for (const payment of payments.toSorted((a, b) => a.due_date.localeCompare(b.due_date))) {
    const { status, clients: client } = payment.policies;
    if (status !== "active" || payment.due_date > lastDay || amountOwed(payment) === 0) continue;
    byClient.set(client.id, [...(byClient.get(client.id) ?? []), payment]);
  }

  const plan: ReminderPlan = { due: [], leftOut: [] };
  for (const clientPayments of byClient.values()) {
    const client = clientPayments[0].policies.clients;
    const who = { clientId: client.id, clientName: oneLine(client.name) };
    const mentions = clientPayments.flatMap((payment) => paymentsToMention(payment.policies, [payment]));
    const allowed = permissions.get(client.id);
    const notAllowed = whyNotAllowed(allowed === undefined ? null : { allowed });
    const phone = whatsAppNumber(client.phone);
    const recentReminder = clientPayments
      .flatMap((payment) => payment.reminder_logs)
      .find((log) => log.status !== "failed" && Date.parse(log.created_at) > recently);

    if (recentReminder?.status === "sent") continue;

    if (allowed === false) {
      plan.leftOut.push({ ...who, reason: notAllowed! });
    } else if (recentReminder?.template_name === null && recentReminder.message_id) {
      plan.leftOut.push({
        ...who,
        reason: `You opened a message in your own WhatsApp on ${formatDate(recentReminder.created_at)}. Say at the top of the page whether you sent it.`
      });
    } else if (recentReminder) {
      // It is being sent right now, WhatsApp never answered, the server stopped
      // halfway, or the conversation was deleted before the agent said whether a
      // message in their own WhatsApp was sent. The message may have gone out, so the client is not messaged
      // again yet.
      plan.leftOut.push({
        ...who,
        reason: `A reminder was started on ${formatDate(recentReminder.created_at)}, but it is not certain that it was sent. The next one can go out ${DAYS_BETWEEN_REMINDERS} days later.`
      });
    } else if (!phone) {
      plan.leftOut.push({
        ...who,
        reason: `"${client.phone}" is not a number WhatsApp can use. Enter 10 digits, or + and the country code.`
      });
    } else if (notAllowed) {
      plan.leftOut.push({ ...who, reason: notAllowed, needsPermission: { phone, mentions } });
    } else {
      plan.due.push({ ...who, phone, text: listPayments(mentions), payments: clientPayments, mentions });
    }
  }

  return plan;
}
