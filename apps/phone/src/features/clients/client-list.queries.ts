import { dayInIndia, daysBetween } from "@policydesk/shared/dates";
import { amountOwed, paymentState } from "@policydesk/shared/payment-status";
import { currentPayment, policyFacts, type PolicyFacts } from "@policydesk/shared/rosette";
import { fetchRows, type Query } from "@/features/fetch-rows";
import type { Payment } from "@/features/payments/payment.types";
import { supabase } from "@/lib/supabase";
import type { Client } from "./client.types";

type ListedClient = Pick<Client, "id" | "name" | "phone" | "customer_id" | "email"> & {
  policies: {
    policy_number: string | null;
    payments: Pick<Payment, "status" | "due_date" | "amount_due" | "amount_paid">[];
  }[];
};

export type ClientRow = Pick<Client, "id" | "name" | "phone" | "customer_id" | "email"> & {
  policyNumbers: string[];
  hasPolicy: boolean;
  /** What is late, or else what is due next. Null when nothing is open. */
  owes: { amount: number; dueDate: string | null; daysLate: number } | null;
};

/** All clients from A to Z, each with the payments that are still open. */
export async function fetchClientRows(signal: AbortSignal): Promise<ClientRow[]> {
  const clients = await fetchRows(
    (from, to) =>
      supabase
        .from("clients")
        .select("id, name, phone, customer_id, email, policies(policy_number, payments(status, due_date, amount_due, amount_paid))")
        .neq("policies.payments.status", "paid")
        .order("name")
        .order("id")
        .range(from, to) as unknown as Query<ListedClient>,
    signal,
  );
  const today = dayInIndia();

  return clients.map(({ policies, ...client }) => ({
    ...client,
    policyNumbers: policies.flatMap(({ policy_number }) => policy_number ?? []),
    hasPolicy: policies.length > 0,
    owes: whatIsOwed(policies.flatMap(({ payments }) => payments), today),
  }));
}

function whatIsOwed(open: ListedClient["policies"][number]["payments"], today: string): ClientRow["owes"] {
  const next = currentPayment(open);
  if (!next) return null;

  const isLate = paymentState(next, today) === "overdue";
  const counted = open.filter((payment) =>
    isLate ? paymentState(payment, today) === "overdue" : payment.due_date === next.due_date,
  );
  return {
    amount: counted.reduce((total, payment) => total + amountOwed(payment), 0),
    dueDate: next.due_date,
    daysLate: isLate ? daysBetween(next.due_date!, today) : 0,
  };
}

/** The drawing next to a client: the policy that needs attention first. */
export type Mark = { facts: PolicyFacts; typeName: string };

type PolicyHistory = {
  client_id: string;
  frequency: string | null;
  insurance_types: { name: string };
  payments: Pick<Payment, "id" | "status" | "due_date" | "paid_on">[];
};

/** Needs every payment of these clients, so it is asked only for the ones on the screen. */
export async function fetchMarks(clientIds: string[], signal: AbortSignal): Promise<Record<string, Mark>> {
  const { data, error } = await supabase
    .from("policies")
    .select("client_id, frequency, insurance_types(name), payments(id, status, due_date, paid_on)")
    .in("client_id", clientIds)
    .order("created_at", { ascending: false })
    .abortSignal(signal);
  if (error) throw error;

  const firstDue: Record<string, string> = {};
  const marks: Record<string, Mark> = {};
  for (const policy of data as unknown as PolicyHistory[]) {
    const current = currentPayment(policy.payments);
    // A policy with nothing open comes after all others.
    const due = current && current.status !== "paid" ? current.due_date ?? "9998" : "9999";
    if (due >= (firstDue[policy.client_id] ?? "99999")) continue;
    firstDue[policy.client_id] = due;
    marks[policy.client_id] = {
      facts: policyFacts(policy.payments, policy.frequency),
      typeName: policy.insurance_types.name,
    };
  }
  return marks;
}
