export type Payment = {
  id: string;
  policy_id: string;
  amount_due?: number | null;
  amount_paid?: number | null;
  paid_on?: string | null;
  due_date?: string | null;
  status: string;
  created_at: string;
};

export type PaymentWithPolicy = Payment & {
  policies: {
    id: string;
    billing_mode?: "once" | "expiry" | null;
    policy_number?: string | null;
    clients: { id: string; name: string; phone: string; customer_id?: string | null };
    insurers?: { name: string } | null;
    insurance_types: { name: string };
  };
};

export type PaymentInput = {
  policy_id: string;
  amount_due: number;
  due_date: string;
};

export type PaymentView = "unpaid" | "overdue" | "paid";
