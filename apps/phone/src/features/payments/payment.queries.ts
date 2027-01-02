import { supabase } from "@/lib/supabase";
import { dayInIndia } from "@policydesk/shared/dates";
import { changePayment, factsOf, paidFacts, type PaymentOutcome } from "@policydesk/shared/payment-changes";
import { policyFacts } from "@policydesk/shared/rosette";
import { asSeen } from "@policydesk/shared/safe-save";
import { fetchRows } from "@/features/fetch-rows";
import { insertOnce } from "@/features/insert-once";
import { fetchFacts } from "./payment-corrections";
import { Payment, PaymentInput, PaymentWithPolicy } from "./payment.types";

export type PaymentView = "unpaid" | "overdue" | "paid";

/**
 * The first `limit` payments of a view: the oldest debts, or the latest that were paid. With `last`, the ones that
 * come after it. A place in the list would not do for that, because payments move up when an earlier one is paid.
 */
export function fetchPayments(
  view: PaymentView,
  limit: number,
  signal: AbortSignal,
  last?: Payment,
  search = "",
): Promise<PaymentWithPolicy[]> {
  const today = dayInIndia();
  const isPaid = view === "paid";
  const day = isPaid ? "paid_on" : "due_date";

  if (search) {
    return fetchRows((from, to) => supabase.rpc("search_payments", {
      p_query: search, p_view: view, p_after: last?.[day] ?? null, p_id: last?.id ?? null,
    }).range(from, to), signal, limit);
  }

  const query = (from: number, to: number) => {
    let payments = supabase
      .from("payments")
      .select("*, policies(billing_mode, policy_number, insurance_types(name), clients(name, customer_id), insurers(name))")
      .order(day, { ascending: !isPaid, nullsFirst: false })
      .order("id")
      .range(from, to);

    payments = isPaid ? payments.eq("status", "paid") : payments.neq("status", "paid");
    if (view === "overdue") payments = payments.lt("due_date", today);
    // Payments without a date come last, so only those can follow another one of them.
    if (last && !last[day]) payments = payments.is(day, null).gt("id", last.id);
    if (last?.[day]) {
      const later = `${day}.${isPaid ? "lt" : "gt"}.${last[day]}`;
      payments = payments.or(`${later},and(${day}.eq.${last[day]},id.gt.${last.id}),${day}.is.null`);
    }
    return payments;
  };

  return fetchRows(query, signal, limit);
}

/** `id` belongs to the form, so that saving it twice adds one payment. */
export function createPayment(id: string, input: PaymentInput, signal: AbortSignal): Promise<void> {
  return insertOnce("payments", { id, ...input }, signal);
}

type History = {
  frequency: string | null;
  insurance_types: { name: string };
  payments: Pick<Payment, "id" | "status" | "due_date" | "paid_on">[];
};

/** Marks a payment as paid as the agent saw it, and returns how the policy stands then when it was saved. */
export async function markPaymentAsPaid(payment: Payment, paidOn: string, signal: AbortSignal) {
  const wanted = paidFacts(payment, paidOn);
  let policy: History | undefined;

  const outcome = await changePayment(wanted, {
    async write() {
      const { data, error } = await asSeen(
        supabase
          .from("payments")
          .update({ status: "paid", amount_paid: payment.amount_due, paid_on: paidOn })
          .eq("id", payment.id),
        factsOf(payment),
      )
        .select("id, policies(frequency, insurance_types(name), payments(id, status, due_date, paid_on))")
        .abortSignal(signal);
      if (error) throw error;
      policy = data[0]?.policies as unknown as History | undefined;
      return data.length > 0;
    },
    read: () => fetchFacts(payment.id, signal),
  });
  if (!policy) return { outcome };

  // The answer shows the other payments as they were before this change, and so also this one.
  const others = policy.payments.filter(({ id }) => id !== payment.id);
  const paid = { ...payment, ...wanted };
  const facts = policyFacts([...others, paid], policy.frequency, paidOn, paid);
  return { outcome, moment: { facts, typeName: policy.insurance_types.name } };
}

/** Puts back what the payment said before it was marked as paid on `paidOn`, unless somebody has changed it since. */
export function undoMarkAsPaid(payment: Payment, paidOn: string, signal: AbortSignal): Promise<PaymentOutcome> {
  const { status, amount_paid, paid_on } = payment;
  return changePayment(factsOf(payment), {
    async write() {
      const { data, error } = await asSeen(
        supabase.from("payments").update({ status, amount_paid, paid_on }).eq("id", payment.id),
        paidFacts(payment, paidOn),
      )
        .select("id")
        .abortSignal(signal);
      if (error) throw error;
      return data.length > 0;
    },
    read: () => fetchFacts(payment.id, signal),
  });
}
