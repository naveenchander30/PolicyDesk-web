import { dayInIndia } from "@policydesk/shared/dates";
import { currentPayment, policyFacts, type PolicyFacts } from "@policydesk/shared/rosette";
import { byNextDue, type NextDue, nextDue } from "@/features/payments/next-due";
import { fetchOpenPayments, groupedBy } from "@/features/payments/open-payments.server";
import type { Payment } from "@/features/payments/payment.types";
import { fetchAllRows } from "@/lib/database";
import { pageOf } from "@/lib/list-page";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { type FoundClient, searchClients } from "./client-search";

export type ClientSort = "due" | "name" | "newest";

type ClientRow = { id: string; name: string; customer_id?: string | null; phone: string; created_at?: string };

export type ListedClient = ClientRow & {
  due: NextDue;
  /** Their policies, the most urgent first. */
  policies: { id: string; typeName: string; facts: PolicyFacts }[];
  /** The policies that fit a search. */
  found: FoundClient["policies"];
};

type PolicyRow = {
  id: string;
  client_id: string;
  frequency: string | null;
  insurance_types: { name: string };
  payments: Pick<Payment, "id" | "status" | "due_date" | "paid_on" | "amount_due" | "amount_paid">[];
};

/** The largest number of clients one search brings. */
const MOST_FOUND = 100;

/** One page of the clients, either all of them in an order, or those that fit a search. */
export async function fetchClientPage({ query, sort, page }: { query: string; sort: ClientSort; page: number }) {
  const supabase = await createServerSupabaseClient();
  const today = dayInIndia();
  const [{ clients, total }, open] = await Promise.all([
    query
      ? searchClients(supabase, query, MOST_FOUND)
      : fetchAllRows<ClientRow>((from, to) =>
          supabase.from("clients").select("id, name, customer_id, phone, created_at", { count: "exact" }).order("id").range(from, to)
        ).then((clients) => ({ clients, total: clients.length })),
    fetchOpenPayments(supabase)
  ]);

  const openOf = groupedBy(open, (payment) => payment.policies.client_id);
  const listed = clients.map((client) => ({ ...client, due: nextDue(openOf.get(client.id) ?? [], today) }));
  // With a fixed language the order is the same on every server.
  const byName = (a: ClientRow, b: ClientRow) => a.name.localeCompare(b.name, "en-IN") || a.id.localeCompare(b.id);
  // What a search found stays in the order of the search, best first.
  if (!query) {
    listed.sort((a, b) => {
      if (sort === "newest") return ((b as ClientRow).created_at ?? "").localeCompare((a as ClientRow).created_at ?? "") || byName(a, b);
      return (sort === "due" && byNextDue(a.due, b.due)) || byName(a, b);
    });
  }

  const { rows, ...position } = pageOf(listed, page);
  const ids = rows.map(({ id }) => id);
  const [policies, references] = await Promise.all([
    ids.length ? fetchDrawings(ids) : [],
    query && ids.length ? supabase.from("clients").select("id, customer_id").in("id", ids) : null
  ]);
  if (references?.error) throw references.error;
  const customerIds = new Map(references?.data?.map((row) => [row.id, row.customer_id]));
  const policiesOf = groupedBy(policies, (policy) => policy.client_id);

  return {
    ...position,
    /** How many fit, also when not all of them could be brought. */
    total,
    clients: rows.map((client): ListedClient => ({
      ...client,
      customer_id: customerIds.get(client.id) ?? (client as ClientRow).customer_id,
      found: "policies" in client ? (client.policies as FoundClient["policies"]) : [],
      policies: (policiesOf.get(client.id) ?? [])
        .map(({ id, frequency, insurance_types, payments }) => ({
          id,
          typeName: insurance_types.name,
          facts: policyFacts(payments, frequency, today, currentPayment(payments)),
          due: nextDue(payments, today)
        }))
        .sort((a, b) => byNextDue(a.due, b.due))
        .map(({ due: _, ...policy }) => policy)
    }))
  };

  async function fetchDrawings(clientIds: string[]): Promise<PolicyRow[]> {
    return fetchAllRows<PolicyRow>((from, to) =>
      supabase
        .from("policies")
        .select("id, client_id, frequency, insurance_types(name), payments(id, status, due_date, paid_on, amount_due, amount_paid)", { count: "exact" })
        .in("client_id", clientIds)
        .eq("status", "active")
        .order("id")
        .range(from, to)
        .overrideTypes<PolicyRow[], { merge: false }>()
    );
  }
}
