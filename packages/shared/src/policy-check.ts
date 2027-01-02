import { TEXTS } from "./texts";

export type PolicyFacts = {
  billing_mode?: "expiry" | "once" | null;
  premium_amount?: number | null;
  frequency?: string | null;
  /** The first instalment. */
  due_date?: string | null;
  starts_on?: string | null;
  expires_on?: string | null;
  last_premium_on?: string | null;
  auto_instalments?: boolean;
};

export type PolicyProblems = Partial<Record<keyof PolicyFacts, string>>;

/** What is missing or contradicts itself, one text per field. Empty when the policy can be saved. */
export function checkPolicy(policy: PolicyFacts): PolicyProblems {
  const texts = TEXTS.policy;
  const { due_date, starts_on, expires_on, last_premium_on } = policy;
  const problems: PolicyProblems = {};

  if (starts_on && expires_on && expires_on < starts_on) problems.expires_on = texts.endBeforeStart;
  if (!policy.auto_instalments) return problems;

  if (!policy.premium_amount) problems.premium_amount = policy.billing_mode === "once" ? TEXTS.payment.amountMissing : texts.premiumMissing;
  if (!policy.frequency) problems.frequency = texts.frequencyMissing;
  if (policy.billing_mode === "once" && !starts_on) problems.starts_on = "Enter the service date.";
  else if (policy.billing_mode === "expiry" && !expires_on) problems.expires_on = "Enter the expiry date to schedule payments.";
  else if (!due_date) problems.due_date = texts.firstDayMissing;
  else if (expires_on && (due_date > expires_on || (!policy.billing_mode && due_date === expires_on))) problems.due_date = texts.firstDayAfterEnd;
  if (due_date && last_premium_on && last_premium_on < due_date) problems.last_premium_on = texts.lastDayBeforeFirst;
  return problems;
}
