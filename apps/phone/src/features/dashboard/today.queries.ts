import { addDays, dayInIndia } from "@policydesk/shared/dates";
import { graceOf } from "@policydesk/shared/grace";
import { amountOwed } from "@policydesk/shared/payment-status";
import { ribbonDays, ribbonInWords, totalsByDay } from "@policydesk/shared/ribbon";
import { policyFacts } from "@policydesk/shared/rosette";
import type { Payment } from "@/features/payments/payment.types";
import { fetchRows, type Query } from "@/features/fetch-rows";
import { graceInShort } from "@/features/policies/policy-words";
import { fetchRenewals } from "@/features/policies/renewals";
import { supabase } from "@/lib/supabase";
import { fetchDashboardStats } from "./dashboard.queries";

// How many payments each part of the list shows. The sums and counts always cover all of them.
const ROWS_PER_GROUP = 25;
const DAYS_AHEAD = 30;
// A phone is too narrow for more than two weeks to each side.
const RIBBON_DAYS = 14;

type OwedPayment = Pick<Payment, "status" | "amount_due" | "amount_paid"> & {
  due_date: string;
  policies: { client_id: string };
};

type PaymentOfPolicy = Payment & {
  policies: {
    policy_number: string | null;
    billing_mode?: string | null;
    frequency: string | null;
    clients: { id: string; name: string };
    grace_days: number | null;
    insurance_types: { name: string; category: string | null };
    payments: Pick<Payment, "id" | "status" | "due_date" | "paid_on" | "amount_due" | "amount_paid">[];
  };
};

const sum = (amounts: number[]) => amounts.reduce((total, amount) => total + amount, 0);

/** All that is late or due in the 30 days ahead, with few columns: its sums need every late payment, however old. */
function fetchOwed(end: string, signal: AbortSignal): Promise<OwedPayment[]> {
  return fetchRows(
    (from, to) =>
      supabase
        .from("payments")
        .select("status, due_date, amount_due, amount_paid, policies(client_id)")
        .neq("status", "paid")
        .lt("due_date", end)
        .order("due_date")
        .order("id")
        .range(from, to) as unknown as Query<OwedPayment>,
    signal,
  );
}

/** Names and payment histories, only for the rows on the screen. */
async function fetchDue(from: string | null, to: string, today: string, signal: AbortSignal) {
  let query = supabase
    .from("payments")
    .select(
      "*, policies(policy_number, billing_mode, frequency, grace_days, clients(id, name), insurance_types(name, category), payments(id, status, due_date, paid_on, amount_due, amount_paid))",
    )
    .neq("status", "paid")
    .lt("due_date", to);
  if (from) query = query.gte("due_date", from);

  const { data, error } = await query.order("due_date").order("id").limit(ROWS_PER_GROUP).abortSignal(signal);
  if (error) throw error;

  return (data as unknown as PaymentOfPolicy[]).map(({ policies: policy, ...payment }) => ({
    payment,
    owed: amountOwed(payment),
    client: policy.clients,
    typeName: policy.insurance_types.name,
    grace: graceInShort(graceOf(policy, policy.payments, today)),
    facts: policyFacts(policy.payments, policy.frequency, today, payment),
  }));
}

export type TodayRow = Awaited<ReturnType<typeof fetchDue>>[number];
export type Today = Awaited<ReturnType<typeof fetchToday>>;

/** What is late, due this week and due later, and the five figures of the whole book. */
export async function fetchToday(signal: AbortSignal) {
  const today = dayInIndia();
  const weekEnd = addDays(today, 7);
  const end = addDays(today, DAYS_AHEAD + 1);

  const periods = [
    { key: "late", from: null, to: today },
    { key: "week", from: today, to: addDays(weekEnd, 1) },
    { key: "later", from: addDays(weekEnd, 1), to: end },
  ] as const;

  const [stats, renewals, owed, ...lists] = await Promise.all([
    fetchDashboardStats(signal),
    // Payments are what this page is for, so it opens without the line about renewals too.
    fetchRenewals(signal).catch(() => null),
    fetchOwed(end, signal),
    ...periods.map(({ from, to }) => fetchDue(from, to, today, signal)),
  ]);

  const groups = periods.map(({ key, from, to }, i) => {
    const payments = owed.filter(({ due_date }) => due_date < to && (!from || due_date >= from));
    return { key, data: lists[i], count: payments.length, owed: sum(payments.map(amountOwed)) };
  });

  const late = owed.filter(({ due_date }) => due_date < today);
  const days = totalsByDay(owed.map((payment) => ({ due_date: payment.due_date, amount: amountOwed(payment) })));

  return {
    today,
    weekEnd,
    stats,
    renewals,
    groups: groups.filter(({ count, data }) => count > 0 || data.length > 0),
    lateClients: new Set(late.map(({ policies }) => policies.client_id)).size,
    ribbon: {
      days,
      range: ribbonDays(days, today, RIBBON_DAYS, RIBBON_DAYS),
      words: ribbonInWords(days, today),
    },
  };
}
