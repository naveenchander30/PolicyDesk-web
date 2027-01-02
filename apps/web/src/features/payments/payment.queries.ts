import { createBrowserSupabaseClient } from "@/lib/supabase/browser";
import { changePayment, factsOf, paidFacts, type PaymentOutcome } from "@policydesk/shared/payment-changes";
import type { PaymentFacts } from "@policydesk/shared/payment-correction";
import { dayInIndia } from "@policydesk/shared/dates";
import { insertOnce } from "@/lib/insert-once";
import { recordStore } from "@/lib/record-store";
import { Payment, PaymentInput } from "./payment.types";

/** `id` belongs to the form, so that saving it twice adds one payment. */
export function createPaymentFromBrowser(id: string, input: PaymentInput): Promise<void> {
  return insertOnce("payments", { id, ...input });
}

const PAID_WITH = ["status", "amount_paid", "paid_on"] as const;
const paidPart = (facts: PaymentFacts) => Object.fromEntries(PAID_WITH.map((fact) => [fact, facts[fact]])) as Partial<PaymentFacts>;

/** Changes whether a payment is paid, but only while everything else about it is as the agent saw it, too. */
export function setPaid(id: string, seen: PaymentFacts, wanted: PaymentFacts): Promise<PaymentOutcome> {
  const store = recordStore<PaymentFacts>("payments", { id }, createBrowserSupabaseClient());
  return changePayment(wanted, { write: () => store.write(paidPart(wanted), seen), read: () => store.read() });
}

/** Marks a payment as paid today, with the amount that the agent saw. */
export const markPaymentPaid = (payment: Payment, today = dayInIndia()) => setPaid(payment.id, factsOf(payment), paidFacts(payment, today));

/** Puts back what the payment said before it was marked as paid on `paidOn`. A later change by somebody else is kept. */
export const undoMarkPaid = (payment: Payment, paidOn: string) => setPaid(payment.id, paidFacts(payment, paidOn), factsOf(payment));
