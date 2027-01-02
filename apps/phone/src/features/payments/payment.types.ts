import type { PolicyWithDetails } from "@/features/policies/policy.types";

export interface Payment {
  id: string;
  policy_id: string;
  amount_due: number | null;
  amount_paid: number | null;
  paid_on: string | null;
  due_date: string | null;
  status: "pending" | "paid";
  created_at: string;
}

export interface PaymentWithPolicy extends Payment {
  policies: Pick<PolicyWithDetails, "policy_number" | "billing_mode" | "insurance_types" | "clients" | "insurers">;
}

export type PaymentInput = Pick<Payment, "policy_id" | "amount_due" | "due_date"> &
  Partial<Pick<Payment, "status" | "amount_paid" | "paid_on">>;
