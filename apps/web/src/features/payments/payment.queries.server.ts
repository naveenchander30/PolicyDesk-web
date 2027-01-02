import { createServerSupabaseClient } from "@/lib/supabase/server";
import { instalmentsReady } from "@/features/policies/instalments-ready.server";
import { fetchCount, fetchOne } from "@/lib/database";
import { dayInIndia } from "@policydesk/shared/dates";
import { Payment, PaymentView, PaymentWithPolicy } from "./payment.types";

const PAGE_SIZE = 50;

export type PaymentPage = {
  payments: PaymentWithPolicy[];
  total: number;
  /** Position of the first payment on this page, counted from 1. */
  first: number;
  page: number;
  lastPage: number;
};

export async function fetchPaymentsByPolicy(policyId: string): Promise<Payment[]> {
  await instalmentsReady();
  const supabase = await createServerSupabaseClient();
  const { data, error } = await supabase
    .from("payments")
    .select("*")
    .eq("policy_id", policyId)
    // The latest first, so that an open payment is not below many years of paid ones.
    .order("due_date", { ascending: false });

  if (error) throw error;
  return data || [];
}

export async function fetchPayment(id: string): Promise<Payment | null> {
  const supabase = await createServerSupabaseClient();
  return fetchOne(supabase.from("payments").select("*").eq("id", id).maybeSingle());
}

/** One page of a view. A page past the end, for example after its last payment was marked as paid, gives the last one. */
export async function fetchPaymentPage(view: PaymentView, requestedPage: number, query = ""): Promise<PaymentPage> {
  await instalmentsReady();
  const supabase = await createServerSupabaseClient();

  function inView(columns: string, options?: { count: "exact"; head: true }) {
    const payments = supabase.from("payments").select(columns, options);
    if (view === "paid") return payments.eq("status", "paid");
    const unpaid = payments.neq("status", "paid");
    return view === "overdue" ? unpaid.lt("due_date", dayInIndia()) : unpaid;
  }

  const search = (from: number, to: number) =>
    supabase.rpc("search_payments", { p_view: view, p_query: query }, { count: "exact" }).range(from, to);
  const total = await fetchCount(query ? search(0, 0) : inView("id", { count: "exact", head: true }));
  const lastPage = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const page = Math.min(requestedPage, lastPage);
  const from = (page - 1) * PAGE_SIZE;

  const { data, error } = query ? await search(from, from + PAGE_SIZE - 1) :
    await inView("*, policies(id, billing_mode, policy_number, clients(id, name, phone, customer_id), insurers(name), insurance_types(name))")
    .order(view === "paid" ? "paid_on" : "due_date", { ascending: view !== "paid", nullsFirst: false })
    .order("id")
    .range(from, from + PAGE_SIZE - 1);

  if (error) throw error;
  return { payments: data as unknown as PaymentWithPolicy[], total, first: from + 1, page, lastPage };
}
