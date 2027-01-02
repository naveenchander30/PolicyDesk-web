import { matchesService } from "@policydesk/shared/services";
import { dayInIndia } from "@policydesk/shared/dates";
import { currentPayment, policyFacts, type PolicyFacts } from "@policydesk/shared/rosette";
import { searchClients } from "@/features/clients/client-search";
import { byNextDue, type NextDue, nextDue } from "@/features/payments/next-due";
import { fetchOpenPayments, groupedBy } from "@/features/payments/open-payments.server";
import { fetchAllRows } from "@/lib/database";
import { pageOf } from "@/lib/list-page";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import type { PolicyWithHistory } from "./policy.types";

type LightPolicy = Pick<PolicyWithHistory, "id" | "client_id" | "status" | "insurance_types" | "clients" | "insurers" | "vehicle_number" | "policy_number">;
export type ListedPolicy = Omit<PolicyWithHistory, "payments"> & { due: NextDue; facts: PolicyFacts };

const MOST_FOUND = 100;

/** One page of the policies, whatever is late first. A search looks at clients, numbers, vehicles and types. */
export async function fetchPolicyPage({ query, page }: { query: string; page: number }) {
  const supabase = await createServerSupabaseClient();
  const today = dayInIndia();
  const [all, open, search] = await Promise.all([
    fetchAllRows<LightPolicy>((from, to) =>
      supabase
        .from("policies")
        .select("id, client_id, status, policy_number, vehicle_number, insurance_types(name), clients(name, customer_id), insurers(name)", { count: "exact" })
        .order("id")
        .range(from, to)
        .overrideTypes<LightPolicy[], { merge: false }>()
    ),
    fetchOpenPayments(supabase),
    query ? searchClients(supabase, query, MOST_FOUND) : null
  ]);

  // A client who fits brings all their policies. When only some of the policies fit, only those are meant.
  const policyIds = new Set(search?.clients.flatMap(({ policies }) => policies.map(({ id }) => id)));
  const clientIds = new Set(search?.clients.filter(({ policies }) => policies.length === 0).map(({ id }) => id));
  const fitting = search
    ? all.filter((policy) => policyIds.has(policy.id) || clientIds.has(policy.client_id) || matchesService(policy, query))
    : all;

  const openOf = groupedBy(open, ({ policy_id }) => policy_id);
  const sorted = fitting
    .map((policy) => ({ ...policy, due: nextDue(openOf.get(policy.id) ?? [], today) }))
    // An inactive policy is only of interest when nothing is open.
    .sort((a, b) => byNextDue(a.due, b.due) || a.status.localeCompare(b.status) || a.id.localeCompare(b.id));

  const { rows, ...position } = pageOf(sorted, page);
  const { data, error } = rows.length === 0
    ? { data: [], error: null }
    : await supabase
        .from("policies")
        .select("*, insurance_types(name, category), clients(id, name, customer_id), insurers(name), payments(*)")
        .in("id", rows.map(({ id }) => id));
  if (error) throw error;
  const details = new Map((data as PolicyWithHistory[]).map((policy) => [policy.id, policy]));

  return {
    ...position,
    /** Whether the search found more clients than it brings. */
    hasMore: search !== null && search.total > search.clients.length,
    policies: rows.flatMap(({ id, due }): ListedPolicy[] => {
      const policy = details.get(id);
      // Deleted between the two questions.
      if (!policy) return [];
      const { payments, ...rest } = policy;
      return [{ ...rest, due, facts: policyFacts(payments, policy.frequency, today, currentPayment(payments)) }];
    })
  };
}
