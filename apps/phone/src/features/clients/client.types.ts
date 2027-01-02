import type { Payment } from "@/features/payments/payment.types";
import type { Policy } from "@/features/policies/policy.types";

export interface Client {
  id: string;
  name: string;
  customer_id?: string | null;
  phone: string;
  email: string | null;
  notes: string | null;
  created_at: string;
}

export type ClientInput = Pick<Client, "name" | "customer_id" | "phone" | "email" | "notes">;

/** Put together in the web app. */
export interface Family {
  name: string;
  /** Who is told about the payments of all. */
  contact_client_id: string | null;
  clients: Pick<Client, "id" | "name">[];
}

export interface ClientWithPolicies extends Client {
  families: Family | null;
  policies: (Policy & {
    insurance_types: { name: string; category: string | null };
    payments: Payment[];
  })[];
}
