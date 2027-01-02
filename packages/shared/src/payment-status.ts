import { dayInIndia } from "./dates";

export type PaymentState = "paid" | "overdue" | "pending";

type PaymentFacts = {
  status: string;
  due_date?: string | null;
  amount_due?: number | null;
  amount_paid?: number | null;
};

/**
 * A payment is overdue when it is not paid and its due date has passed. This is
 * always worked out, never stored: a stored status would be wrong from midnight.
 */
export function paymentState(payment: PaymentFacts, today: string = dayInIndia()): PaymentState {
  if (payment.status === "paid") return "paid";
  return payment.due_date && payment.due_date < today ? "overdue" : "pending";
}

/** What the client still has to pay. */
export function amountOwed(payment: PaymentFacts): number {
  if (payment.status === "paid") return 0;
  return Math.max(Math.round((payment.amount_due ?? 0) * 100) - Math.round((payment.amount_paid ?? 0) * 100), 0) / 100;
}
