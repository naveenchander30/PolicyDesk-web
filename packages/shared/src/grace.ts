// How long a premium can usually be paid late. These are the usual rules in India,
// with their sources in docs/grace-periods.md. They are guidance for the agent and
// no promise of cover, and the texts say so.
import { addDays, dayInIndia, formatDate } from "./dates";
import { amountOwed } from "./payment-status";
import { fill, TEXTS } from "./texts";

export type Category = keyof typeof TEXTS.category;

type PolicyTerms = {
  billing_mode?: string | null;
  frequency?: string | null;
  /** The agent's own number for this policy. It goes before the usual rule. */
  grace_days?: number | null;
  insurance_types: { category?: string | null };
};

type Due = { status: string; due_date?: string | null; amount_due?: number | null; amount_paid?: number | null };

/** The days that are usual, or null when there is no rule to go by. */
export function usualGraceDays(category: string | null | undefined, frequency: string | null | undefined): number | null {
  if (category === "motor") return 0;
  if (category !== "life" && category !== "health") return null;
  if (frequency === "monthly") return 15;
  return frequency === "quarterly" || frequency === "half_yearly" || frequency === "yearly" ? 30 : null;
}

export type Grace =
  /** Nothing is late. */
  | { state: "fine" }
  /** Late, but usually still in time. On the last day, daysLeft is 0. */
  | { state: "running"; until: string; daysLeft: number }
  /** The usual time is over, so the policy may have lapsed. */
  | { state: "over"; until: string; days: number }
  /** Late, and no rule is known. */
  | { state: "unknown" };

/** Counts from the oldest premium of the policy that is not paid. */
export function graceOf(policy: PolicyTerms, payments: Due[], today: string = dayInIndia()): Grace {
  if (policy.billing_mode === "once") return { state: "fine" };
  const oldest = payments
    .filter((payment) => payment.due_date && payment.due_date < today && amountOwed(payment) > 0)
    .map((payment) => payment.due_date as string)
    .sort()[0];
  if (!oldest) return { state: "fine" };

  const days = policy.grace_days ?? usualGraceDays(policy.insurance_types.category, policy.frequency);
  if (days === null) return { state: "unknown" };
  const until = addDays(oldest, days);
  if (until < today) return { state: "over", until, days };
  return { state: "running", until, daysLeft: (Date.parse(until) - Date.parse(today)) / 86_400_000 };
}

/** One sentence for the agent, or null when nothing is late. Show TEXTS.grace.help with it. */
export function graceText(grace: Grace): string | null {
  const texts = TEXTS.grace;
  if (grace.state === "fine") return null;
  if (grace.state === "unknown") return texts.unknown;
  const day = formatDate(grace.until);
  if (grace.state === "over") return fill(grace.days === 0 ? texts.none : texts.over, { day });
  if (grace.daysLeft === 0) return texts.lastDay;
  return grace.daysLeft === 1 ? fill(texts.oneDayLeft, { day }) : fill(texts.daysLeft, { days: grace.daysLeft, day });
}
