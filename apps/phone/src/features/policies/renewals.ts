import { anniversary } from "@policydesk/shared/services";
import { addDays, dayInIndia } from "@policydesk/shared/dates";
import { supabase } from "@/lib/supabase";
import type { Policy, PolicyInput } from "./policy.types";

export type Renewal = {
  policy_id: string;
  policy_number: string | null;
  expires_on: string;
  premium_amount: number | null;
  insurance_type: string;
  client_id: string;
  client_name: string;
  client_phone: string;
};

/** Active policies that end within 45 days or ended in the last 90, and that nobody has renewed or closed. */
export async function fetchRenewals(signal: AbortSignal): Promise<Renewal[]> {
  const today = dayInIndia();
  const { data, error } = await supabase
    .rpc("open_renewals", { p_from: addDays(today, -90), p_until: addDays(today, 45) })
    .abortSignal(signal);
  if (error) throw error;
  return data;
}

/**
 * Notes that the client does not renew, or takes that back. It counts for this end date only, so a policy that is
 * extended comes up again. False when the policy has another end date by now, or is gone.
 */
export async function closeRenewal(renewal: Renewal, isClosed: boolean, signal: AbortSignal): Promise<boolean> {
  const { data, error } = await supabase
    .from("policies")
    .update({ renewal_closed_for: isClosed ? renewal.expires_on : null })
    .eq("id", renewal.policy_id)
    .eq("expires_on", renewal.expires_on)
    .select("id")
    .abortSignal(signal);
  if (error) throw error;
  return data.length > 0;
}

/** What a policy that follows `old` starts with. The agent checks it before it is saved. */
export function renewalOf(old: Policy): PolicyInput {
  const startsOn = old.expires_on ? addDays(old.expires_on, 1) : null;
  return {
    client_id: old.client_id,
    insurance_type_id: old.insurance_type_id,
    policy_number: null,
    signed_on: null,
    starts_on: startsOn,
    // From the old expiry, so that the day stays the same year after year.
    expires_on: old.expires_on ? anniversary(old.expires_on) : null,
    premium_amount: old.premium_amount,
    frequency: old.frequency,
    due_date: startsOn,
    last_premium_on: null,
    auto_instalments: old.auto_instalments,
    grace_days: old.grace_days,
    status: "active",
    renews_policy_id: old.id,
    // Keep the company and the vehicle on renewal.
    insurer_id: old.insurer_id,
    vehicle_number: old.vehicle_number,
  };
}
