import { createServerSupabaseClient } from "@/lib/supabase/server";
import { fetchAllRows, fetchOne } from "@/lib/database";
import { instalmentsReady } from "./instalments-ready.server";
import { Policy, PolicyOfClient, PolicyWithDetails, PolicyWithHistory } from "./policy.types";

export async function fetchPoliciesByClient(clientId: string): Promise<PolicyWithHistory[]> {
  await instalmentsReady();
  const supabase = await createServerSupabaseClient();
  const { data, error } = await supabase
    .from("policies")
    .select("*, insurance_types(name, category), clients(id, name, customer_id), insurers(name), payments(*)")
    .eq("client_id", clientId)
    .order("created_at", { ascending: false });

  if (error) throw error;
  return data || [];
}

/** The policy that follows this one, when it was renewed already. */
export async function fetchFollower(id: string): Promise<Pick<Policy, "id" | "policy_number"> | null> {
  const supabase = await createServerSupabaseClient();
  return fetchOne(supabase.from("policies").select("id, policy_number").eq("renews_policy_id", id).maybeSingle());
}

export async function fetchAllPolicies(): Promise<PolicyWithDetails[]> {
  const supabase = await createServerSupabaseClient();
  return fetchAllRows((from, to) =>
    supabase
      .from("policies")
      .select("*, insurance_types(name, category), clients(id, name, customer_id), insurers(name)", { count: "exact" })
      .order("created_at", { ascending: false })
      .order("id")
      .range(from, to)
  );
}

export async function fetchPolicy(id: string): Promise<PolicyOfClient | null> {
  const supabase = await createServerSupabaseClient();
  return fetchOne(
    supabase.from("policies").select("*, insurance_types(name, category), insurers(name), clients(id, name, phone, customer_id)").eq("id", id).maybeSingle()
  );
}
