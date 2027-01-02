import type { SupabaseClient } from "@supabase/supabase-js";
import { anniversary } from "@policydesk/shared/services";
import { addDays, dayInIndia } from "@policydesk/shared/dates";
import { fetchAllRows } from "@/lib/database";
import type { PolicyInput } from "./policy.types";

// These work with the browser's client and the server's.

export type OpenRenewal = {
  policy_id: string;
  policy_number: string | null;
  expires_on: string;
  premium_amount: number | null;
  insurance_type: string;
  client_id: string;
  client_name: string;
  client_phone: string;
};

/** Active policies that end soon or ended lately, and that nobody has renewed or closed. The next one first. */
export async function fetchOpenRenewals(
  supabase: SupabaseClient,
  { today = dayInIndia(), daysAhead = 45, daysBack = 90 } = {}
): Promise<OpenRenewal[]> {
  const range = { p_from: addDays(today, -daysBack), p_until: addDays(today, daysAhead) };
  return fetchAllRows<OpenRenewal>((first, last) =>
    supabase
      .rpc("open_renewals", range, { count: "exact" })
      // The same order as in the function, which a new request does not promise by itself.
      .order("expires_on")
      .order("client_name")
      .order("policy_id")
      .range(first, last)
  );
}

/**
 * Notes that the client does not renew, or takes that back. It counts for this end date only, so a policy that is extended
 * comes up again. Answers false when the policy has another end date by now or is gone: nothing was changed then.
 */
export async function closeRenewal(
  supabase: SupabaseClient,
  renewal: Pick<OpenRenewal, "policy_id" | "expires_on">,
  isClosed: boolean
): Promise<boolean> {
  const { data, error } = await supabase
    .from("policies")
    .update({ renewal_closed_for: isClosed ? renewal.expires_on : null })
    .eq("id", renewal.policy_id)
    .eq("expires_on", renewal.expires_on)
    .select("id");
  if (error) throw error;
  return data.length > 0;
}

/** What a policy that follows `old` starts with. The agent checks it before it is saved. */
export function renewalOf(old: PolicyInput & { id: string }): PolicyInput {
  const startsOn = old.expires_on ? addDays(old.expires_on, 1) : null;
  return {
    client_id: old.client_id,
    insurance_type_id: old.insurance_type_id,
    policy_number: null,
    signed_on: null,
    starts_on: startsOn,
    // From the old expiry, so that the day stays the same year after year.
    expires_on: old.expires_on ? anniversary(old.expires_on) : null,
    premium_amount: old.premium_amount ?? null,
    frequency: old.frequency ?? null,
    due_date: startsOn,
    auto_instalments: old.auto_instalments ?? false,
    grace_days: old.grace_days ?? null,
    status: "active",
    renews_policy_id: old.id
  };
}
