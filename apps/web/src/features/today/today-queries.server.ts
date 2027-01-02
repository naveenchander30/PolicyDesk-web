import { addDays, dayInIndia } from "@policydesk/shared/dates";
import { type Grace, graceOf } from "@policydesk/shared/grace";
import { amountOwed } from "@policydesk/shared/payment-status";
import { ribbonDays, ribbonInWords, totalsByDay, type DayTotal, type RibbonDays } from "@policydesk/shared/ribbon";
import { policyFacts, type PolicyFacts } from "@policydesk/shared/rosette";
import { groupedBy } from "@/features/payments/open-payments.server";
import { Payment, PaymentWithPolicy } from "@/features/payments/payment.types";
import { instalmentsReady } from "@/features/policies/instalments-ready.server";
import { byUrgency } from "@/features/policies/grace-words";
import { fetchAllRows } from "@/lib/database";
import { createServerSupabaseClient } from "@/lib/supabase/server";

// How many payments each part of the list shows. The sums and counts above it always cover all of them.
const ROWS_PER_GROUP = 50;
const DAYS_AHEAD = 30;
const DAYS_BACK = 30;

export type TodayRow = {
  payment: Payment;
  owed: number;
  client: { id: string; name: string };
  policyNumber: string | null;
  typeName: string;
  facts: PolicyFacts;
  /** What the drawing says once this payment is paid. */
  factsOncePaid: PolicyFacts;
  /** How long the policy can still be paid late. */
  grace: Grace;
};

export type TodayGroup = {
  key: "late" | "week" | "later";
  rows: TodayRow[];
  /** All payments of this group, also those that are not in `rows`. */
  count: number;
  owed: number;
};

export type Today = {
  today: string;
  weekEnd: string;
  groups: TodayGroup[];
  lateClients: number;
  ribbon: { days: DayTotal[]; range: RibbonDays; words: string };
};

type Terms = { billing_mode?: string | null; frequency: string | null; grace_days: number | null; insurance_types: { category: string | null } };

type OwedPayment = Pick<Payment, "id" | "policy_id" | "status" | "amount_due" | "amount_paid"> & {
  due_date: string;
  policies: { client_id: string } & Terms;
};

type PaymentOfPolicy = PaymentWithPolicy & {
  policies: { frequency?: string | null; payments: Payment[] };
};

/**
 * What is late, due this week and due in the 30 days ahead.
 *
 * The sums need every late payment, however old. They are read with few columns, 1,000 in each request, so 3,000 late
 * payments take three requests. They also decide which late payments come first, because the most urgent one is not the
 * oldest. Names and payment histories are only read for the rows on screen, with one request for each part of the list.
 */
export async function getToday(): Promise<Today> {
  await instalmentsReady();
  const supabase = await createServerSupabaseClient();
  const today = dayInIndia();
  const weekEnd = addDays(today, 7);
  const end = addDays(today, DAYS_AHEAD + 1);

  const periods = [
    { key: "late", from: null, to: today },
    { key: "week", from: today, to: addDays(weekEnd, 1) },
    { key: "later", from: addDays(weekEnd, 1), to: end }
  ] as const;

  const readOwed = async () => {
    const owed = await fetchAllRows<OwedPayment>((from, to) =>
      supabase
        .from("payments")
        .select("id, policy_id, status, due_date, amount_due, amount_paid, policies(client_id, billing_mode, frequency, grace_days, insurance_types(category))", { count: "exact" })
        .neq("status", "paid")
        .lt("due_date", end)
        .order("due_date")
        .order("id")
        .range(from, to)
        .overrideTypes<OwedPayment[], { merge: false }>()
    );
    const late = owed.filter(({ due_date }) => due_date < today);
    const graces = graceByPolicy(late, today);
    const urgent = late
      .map(({ id, policy_id, due_date }) => ({ id, due_date, grace: graces.get(policy_id)! }))
      .sort(byUrgency)
      .slice(0, ROWS_PER_GROUP);
    if (urgent.length === 0) return { owed, late, lateRows: [] };

    const { data, error } = await inFull().in("id", urgent.map(({ id }) => id));
    if (error) throw error;
    const found = new Map((data as unknown as PaymentOfPolicy[]).map((payment) => [payment.id, payment]));
    return {
      owed,
      late,
      // One that was deleted between the two requests is left out.
      lateRows: urgent.flatMap(({ id, grace }) => (found.has(id) ? [toRow(found.get(id)!, today, grace)] : []))
    };
  };

  const inFull = () =>
    supabase
      .from("payments")
      .select("*, policies(id, policy_number, frequency, clients(id, name), insurance_types(name), payments(id, status, due_date, paid_on))");

  const [{ owed, late, lateRows }, ...comingRows] = await Promise.all([
    readOwed(),
    ...periods.slice(1).map(async ({ from, to }) => {
      const { data, error } = await inFull()
        .neq("status", "paid")
        .lt("due_date", to)
        .gte("due_date", from!)
        .order("due_date")
        .order("id")
        .limit(ROWS_PER_GROUP);
      if (error) throw error;
      return (data as unknown as PaymentOfPolicy[]).map((payment) => toRow(payment, today, { state: "fine" }));
    })
  ]);
  const lists = [lateRows, ...comingRows];

  const groups = periods.map(({ key, from, to }, i) => {
    const payments = owed.filter(({ due_date }) => due_date < to && (!from || due_date >= from));
    return { key, rows: lists[i], count: payments.length, owed: sum(payments.map(amountOwed)) };
  });

  const days = totalsByDay(owed.map((payment) => ({ due_date: payment.due_date, amount: amountOwed(payment) })));

  return {
    today,
    weekEnd,
    groups: groups.filter(({ count, rows }) => count > 0 || rows.length > 0),
    lateClients: new Set(late.map(({ policies }) => policies.client_id)).size,
    ribbon: {
      days: withOlderAddedUp(days, addDays(today, -DAYS_BACK)),
      range: ribbonDays(days, today, DAYS_BACK, DAYS_AHEAD),
      words: ribbonInWords(days, today)
    }
  };
}

/** The time to pay late counts from the oldest premium of a policy, so all its payments are looked at together. */
function graceByPolicy(late: OwedPayment[], today: string): Map<string, Grace> {
  const payments = groupedBy(late, ({ policy_id }) => policy_id);
  return new Map([...payments].map(([id, group]) => [id, graceOf(group[0].policies, group, today)]));
}

function toRow({ policies: { payments, frequency, ...policy }, ...payment }: PaymentOfPolicy, today: string, grace: Grace): TodayRow {
  const paid = { ...payment, status: "paid", paid_on: today };
  const others = payments.filter(({ id }) => id !== payment.id);

  return {
    payment,
    owed: amountOwed(payment),
    client: policy.clients,
    policyNumber: policy.policy_number ?? null,
    typeName: policy.insurance_types.name,
    facts: policyFacts(payments, frequency, today, payment),
    factsOncePaid: policyFacts([...others, paid], frequency, today, paid),
    grace
  };
}

/** The ribbon only names the sum of days before it begins, so the browser does not need each of them. */
function withOlderAddedUp(days: DayTotal[], first: string): DayTotal[] {
  const older = days.filter(({ day }) => day < first);
  if (older.length === 0) return days;
  return [
    { day: addDays(first, -1), amount: sum(older.map(({ amount }) => amount)) },
    ...days.filter(({ day }) => day >= first)
  ];
}

const sum = (amounts: number[]) => amounts.reduce((total, amount) => total + amount, 0);
