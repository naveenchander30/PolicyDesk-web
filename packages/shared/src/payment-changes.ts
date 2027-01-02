// What became of a change to a payment that was made with one press: marking as paid, undoing that, or deleting.
import { AMOUNT_HELP, formatRupees, parseRupees } from "./money";
import { amountOwed } from "./payment-status";
import { ALREADY_PAID } from "./errors";
import { PAYMENT_RULES, type PaymentFacts } from "./payment-correction";
import { fill, TEXTS } from "./texts";

type PaymentLike = { [Fact in keyof PaymentFacts]?: PaymentFacts[Fact] | string };

const FACTS = Object.keys(PAYMENT_RULES.fields) as (keyof PaymentFacts)[];

/** Only what an agent can change about a payment, so that it can be compared. */
export const factsOf = (payment: PaymentLike) =>
  Object.fromEntries(FACTS.map((fact) => [fact, payment[fact] ?? null])) as PaymentFacts;

export const isSamePayment = (a: PaymentLike, b: PaymentLike): boolean => {
  const [one, other] = [factsOf(a), factsOf(b)];
  return FACTS.every((fact) => one[fact] === other[fact]);
};

/** What a payment says once it is marked as paid. */
export const paidFacts = (payment: PaymentLike, today: string): PaymentFacts => {
  const facts = factsOf(payment);
  return { ...facts, status: "paid", amount_paid: facts.amount_due, paid_on: today };
};

/** Add just this receipt to the total. A retry compares the original facts, never adds the receipt twice. */
export function partPayment(payment: PaymentLike, text: string): PaymentFacts {
  const before = factsOf(payment);
  const amount = parseRupees(text);
  if (amount === null) throw new Error(AMOUNT_HELP);
  const total = Math.round((before.amount_paid ?? 0) * 100) + Math.round(amount * 100);
  if (before.status !== "pending" || total >= Math.round((before.amount_due ?? 0) * 100)) {
    throw new Error(fill(TEXTS.payment.belowBalance, { amount: formatRupees(amountOwed(before)) }));
  }
  return { ...before, amount_paid: total / 100 };
}

export type PaymentOutcome =
  /** "already" means that the payment says so, but not because of this request. The answer to an earlier one may have been lost. */
  | { state: "saved" }
  | { state: "already" }
  | { state: "gone" }
  | { state: "changed"; now: PaymentFacts };

/**
 * Changes a payment to `wanted`. `write` has to change it only as the agent saw it, and to answer whether it did. When it
 * did not, the payment is read again, so that nothing is said about it that is not true.
 */
export async function changePayment(
  wanted: PaymentFacts,
  { write, read }: { write: () => Promise<boolean>; read: () => Promise<PaymentLike | null> }
): Promise<PaymentOutcome> {
  if (await write()) return { state: "saved" };
  const row = await read();
  if (!row) return { state: "gone" };
  return isSamePayment(row, wanted) ? { state: "already" } : { state: "changed", now: factsOf(row) };
}

type NotSaved = Exclude<PaymentOutcome, { state: "saved" }>;

/** Such as "This payment was changed in the meantime. Nothing was saved. It says now: Amount due: ₹15,000." */
export function whyNotChanged(outcome: NotSaved, seen: PaymentLike): string {
  if (outcome.state === "gone") return TEXTS.payment.gone;
  if (outcome.state === "already") return ALREADY_PAID;
  const before = factsOf(seen);
  const { now } = outcome;
  const facts = FACTS.filter((fact) => now[fact] !== before[fact]).map((fact) => {
    const { label, show } = PAYMENT_RULES.fields[fact]!;
    return `${label}: ${now[fact] === null ? TEXTS.saving.empty : show!(now[fact] as never)}`;
  });
  return fill(TEXTS.payment.changed, { facts: facts.join(", ") });
}

/** The same for "Mark paid". */
export const whyNotMarked = (outcome: NotSaved, seen: PaymentLike): string =>
  outcome.state === "changed" && outcome.now.status === "paid" ? ALREADY_PAID : whyNotChanged(outcome, seen);

/** The same for "Undo", which counts as done when the payment says again what it said before. */
export const whyNotUndone = (outcome: NotSaved): string =>
  outcome.state === "gone" ? TEXTS.payment.notUndoneGone : TEXTS.payment.notUndone;
