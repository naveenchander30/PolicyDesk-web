import { formatRupees } from "@policydesk/shared/money";
import { Policy, PolicyWithDetails } from "./policy.types";

/** "Motor POL-1" */
export function policyLabel(policy: Pick<PolicyWithDetails, "policy_number" | "insurance_types" | "billing_mode">): string {
  if (policy.billing_mode === "once" && !policy.policy_number) return policy.insurance_types.name;
  return `${policy.insurance_types.name} ${policy.policy_number ?? "(no number)"}`;
}

/** Company and amount help tell unnumbered records apart. */
export function policyDetail(policy: Policy & Partial<PolicyWithDetails>): string {
  return [policy.clients?.customer_id, policy.insurers?.name, formatRupees(policy.premium_amount)].filter(Boolean).join(" · ");
}
