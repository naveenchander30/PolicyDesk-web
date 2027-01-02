import { amountOwed } from "./payment-status";
import { formatDate } from "./dates";
import { formatRupees } from "./money";

/** What a message has to say about a payment, wherever it is written from. */
export type PaymentToMention = { id: string; label: string; owed: number; due_date?: string | null };

const MOST_IN_TEXT = 5;

type PaymentRow = {
  id: string;
  status: string;
  due_date?: string | null;
  amount_due?: number | null;
  amount_paid?: number | null;
};

/** The payments of one policy that are still open, oldest first. */
export function paymentsToMention(
  policy: { billing_mode?: string | null; policy_number?: string | null; insurance_types: { name: string } },
  payments: PaymentRow[]
): PaymentToMention[] {
  return payments
    .map((payment) => ({
      id: payment.id,
      label: oneLine(`${policy.insurance_types.name}${policy.billing_mode === "once" ? "" : " policy"} ${policy.policy_number ?? ""}`),
      owed: amountOwed(payment),
      due_date: payment.due_date
    }))
    .filter((payment) => payment.owed > 0)
    .sort(byDueDate);
}

export function byDueDate(a: { due_date?: string | null }, b: { due_date?: string | null }) {
  return (a.due_date ?? "9999").localeCompare(b.due_date ?? "9999");
}

/**
 * What a client should hear about now: everything late or due until the given day, or else the next payment. Instalments
 * are created months ahead, and a message that lists them all looks as if they were all to pay.
 */
export function toRemindNow(payments: PaymentToMention[], until: string): PaymentToMention[] {
  const now = payments.filter(({ due_date }) => !due_date || due_date <= until);
  if (now.length > 0) return now;
  const next = [...payments].sort(byDueDate)[0];
  return payments.filter(({ due_date }) => due_date === next.due_date);
}

/** "Motor policy POL-1: ₹12,000 due 10 Dec 2026; ... and 2 more" */
export function listPayments(payments: PaymentToMention[]): string {
  const parts = payments
    .slice(0, MOST_IN_TEXT)
    .map(({ label, owed, due_date }) => `${label}: ${formatRupees(owed)}${due_date ? ` due ${formatDate(due_date)}` : ""}`);
  const more = payments.length - parts.length;
  if (more > 0) parts.push(`and ${more} more`);
  return parts.join("; ");
}

/** The ready text for the agent's own WhatsApp, which can still be changed. */
export function ownMessageText(clientName: string, payments: PaymentToMention[]): string {
  const greeting = `Hello ${oneLine(clientName)},`;
  if (payments.length === 0) return `${greeting} `;
  return `${greeting} this is a reminder about your payment. ${listPayments(payments)}. If you have already paid, please tell me.`;
}

/** Opens the agent's own WhatsApp with the text filled in. Nothing is sent until the agent presses send there. */
export function ownWhatsAppLink(phone: string, text: string): string {
  return `https://wa.me/${phone.replace(/\D/g, "")}?text=${encodeURIComponent(wellFormed(text))}`;
}

/** WhatsApp refuses a value with line breaks, tabs or several spaces in a row. */
export function oneLine(text: string): string {
  return wellFormed(text).replace(/\s+/g, " ").trim();
}

/** Half an emoji is something no server accepts. Phones without this function do not make any. */
const wellFormed = (text: string) => text.toWellFormed?.() ?? text;
