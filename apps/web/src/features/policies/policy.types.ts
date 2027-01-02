import { Payment } from "@/features/payments/payment.types";

export type Policy = {
  id: string;
  client_id: string;
  insurance_type_id: string;
  billing_mode?: "expiry" | "once" | null;
  policy_number?: string | null;
  signed_on?: string | null;
  expires_on?: string | null;
  premium_amount?: number | null;
  due_date?: string | null;
  frequency?: string | null;
  /** When the cover begins. */
  starts_on?: string | null;
  /** For policies that are paid for a shorter time than they run. */
  last_premium_on?: string | null;
  /** The database creates the payments from premium, frequency and due_date, the first instalment. */
  auto_instalments?: boolean;
  /** Set by the database when a paused policy goes on: the first day that was not asked for. */
  missed_from?: string | null;
  /** Days to pay late. Empty means the usual rule. */
  grace_days?: number | null;
  /** The policy that this one follows. */
  renews_policy_id?: string | null;
  vehicle_number?: string | null;
  insurer_id?: string | null;
  /** The end date for which the agent said that the client does not renew. */
  renewal_closed_for?: string | null;
  status: string;
  created_at: string;
};

export type PolicyInput = {
  client_id: string;
  insurance_type_id: string;
  billing_mode?: "expiry" | "once" | null;
  policy_number?: string | null;
  signed_on?: string | null;
  expires_on?: string | null;
  premium_amount?: number | null;
  due_date?: string | null;
  frequency?: string | null;
  /** When the cover begins. */
  starts_on?: string | null;
  /** For policies that are paid for a shorter time than they run. */
  last_premium_on?: string | null;
  /** The database creates the payments from premium, frequency and due_date, the first instalment. */
  auto_instalments?: boolean;
  /** Days to pay late. Empty means the usual rule. */
  grace_days?: number | null;
  /** The policy that this one follows. */
  renews_policy_id?: string | null;
  vehicle_number?: string | null;
  insurer_id?: string | null;
  status?: string;
};

export type PolicyWithDetails = Policy & {
  insurance_types: { name: string; category?: string | null };
  insurers?: { name: string } | null;
  clients: { id: string; name: string; customer_id?: string | null };
};

export type PolicyWithHistory = PolicyWithDetails & { payments: Payment[] };

/** One policy, with what is needed to write to its client. */
export type PolicyOfClient = PolicyWithDetails & { clients: { id: string; name: string; phone: string } };

export type PolicyWithPayments = PolicyWithDetails & {
  payments: Pick<Payment, "id" | "status" | "due_date" | "amount_due" | "amount_paid">[];
};
