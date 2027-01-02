import type { Payment } from "@/features/payments/payment.types";

export interface Policy {
  id: string;
  client_id: string;
  insurance_type_id: string;
  billing_mode?: "expiry" | "once" | null;
  policy_number: string | null;
  premium_amount: number | null;
  signed_on: string | null;
  expires_on: string | null;
  starts_on: string | null;
  frequency: string | null;
  /** The first instalment. */
  due_date: string | null;
  last_premium_on: string | null;
  /** The database creates the payments according to billing_mode. */
  auto_instalments: boolean;
  /** The agent's own number of days to pay late, in place of the usual one. */
  grace_days: number | null;
  /** Set by the database when a paused policy goes on: the first day that was not asked for. */
  missed_from: string | null;
  /** The company chosen for this policy or service. */
  insurer_id: string | null;
  vehicle_number: string | null;
  /** The policy that this one follows. */
  renews_policy_id: string | null;
  status: "active" | "inactive";
  created_at: string;
}

type Kept = "renews_policy_id" | "insurer_id" | "vehicle_number";

/** What the form saves. A saved policy keeps whatever is left out. */
export type PolicyInput = Omit<Policy, "id" | "missed_from" | "created_at" | Kept> & Partial<Pick<Policy, Kept>>;

export interface PolicyWithDetails extends Policy {
  insurance_types: { name: string; category: string | null };
  clients: { name: string; customer_id?: string | null };
  insurers?: { name: string } | null;
}

export interface PolicyWithPayments extends PolicyWithDetails {
  payments: Payment[];
}
