import { useState } from "react";
import { Button } from "@/components/button";
import { Choices } from "@/components/list-parts";
import { Text } from "@/components/text";
import { recordStore } from "@/lib/record-store";
import { changePayment, factsOf, paidFacts, partPayment, whyNotChanged } from "@policydesk/shared/payment-changes";
import { amountOwed } from "@policydesk/shared/payment-status";
import { AmountField } from "@/components/amount-field";
import { ChoiceField } from "@/components/choice-field";
import { DateField } from "@/components/date-field";
import { Form } from "@/components/form";
import { Loaded, useLoad } from "@/components/load";
import { SwitchField } from "@/components/switch-field";
import { dayInIndia, formatDate } from "@policydesk/shared/dates";
import { AMOUNT_HELP, formatRupees, parseRupees } from "@policydesk/shared/money";
import { checkPayment, type PaymentFacts } from "@policydesk/shared/payment-correction";
import { newId } from "@/lib/new-id";
import { fetchPolicies } from "@/features/policies/policy.queries";
import { policyDetail, policyLabel } from "@/features/policies/policy-label";
import { PolicyWithDetails } from "@/features/policies/policy.types";
import { useAppNavigation, useAppRoute } from "@/navigation/routes";
import { createPayment, fetchPayments } from "./payment.queries";
import { Payment, PaymentInput, PaymentWithPolicy } from "./payment.types";

export default function PaymentFormScreen() {
  const { params } = useAppRoute<"PaymentCreate">();
  if (params && "payment" in params) return <Receipt fixed={params} />;
  return params ? <Manual policyId={params.policyId} /> : <ChoosePayment />;
}

async function openPayments(signal: AbortSignal) {
  const payments = await fetchPayments("unpaid", Infinity, signal);
  return payments.filter((payment) => amountOwed(payment) > 0);
}

function ChoosePayment() {
  const load = useLoad(openPayments);
  const [manual, setManual] = useState(false);
  return <Loaded load={load}>{(payments) => manual || !payments.length
    ? <Manual />
    : <Receipt payments={payments} onManual={() => setManual(true)} />}</Loaded>;
}

function AddService() {
  const navigation = useAppNavigation<"PaymentCreate">();
  return <Button title="Add a policy or service" isQuiet onPress={() => navigation.navigate("PolicyCreate")} />;
}

function Manual({ policyId }: { policyId?: string }) {
  const load = useLoad(fetchPolicies);
  return <Loaded load={load}>{(policies) => <PaymentForm policies={policies} forPolicyId={policyId} />}</Loaded>;
}

type ReceiptProps = {
  fixed?: { payment: Payment; client: string };
  payments?: PaymentWithPolicy[];
  onManual?: () => void;
};

function Receipt({ fixed, payments = [], onManual }: ReceiptProps) {
  const [selected, setSelected] = useState("");
  const [partial, setPartial] = useState(!!fixed);
  const [amount, setAmount] = useState("");
  const payment = fixed?.payment ?? payments.find((row) => row.id === selected);
  const balance = payment ? amountOwed(payment) : null;

  async function save(signal: AbortSignal) {
    if (!payment) throw new Error("Choose a payment.");
    const wanted = partial ? partPayment(payment, amount) : paidFacts(payment, dayInIndia());
    const store = recordStore<PaymentFacts>("payments", payment.id, signal);
    const { status, amount_paid, paid_on } = wanted;
    const outcome = await changePayment(wanted, {
      write: () => store.write({ status, amount_paid, paid_on }, factsOf(payment)),
      read: () => store.read(),
    });
    if (outcome.state === "already") return;
    if (outcome.state !== "saved") throw new Error(whyNotChanged(outcome, payment));
  }

  return (
    <Form saveLabel={partial ? "Save part payment" : "Save full payment"} onSave={save}
      below={onManual && <>
        <AddService />
        <Button title="Add an extra payment" isQuiet onPress={onManual} />
      </>}>
      {fixed ? <Text variant="name">{fixed.client} · {formatDate(fixed.payment.due_date)}</Text> :
        <ChoiceField label="Payment" value={selected} onChange={(id) => { setSelected(id); setAmount(""); }}
          emptyText="No payments left." choices={payments.map((row) => ({
            id: row.id,
            label: [row.policies.clients.name, row.policies.clients.customer_id].filter(Boolean).join(" · "),
            detail: [row.policies.insurers?.name, policyLabel(row.policies), formatDate(row.due_date),
              formatRupees(amountOwed(row))].filter(Boolean).join(" · "),
          }))} />}
      {payment && <Text variant="name">{formatRupees(balance)} left to pay</Text>}
      <Choices value={partial} onChange={setPartial}
        choices={[{ value: false, label: "Full payment" }, { value: true, label: "Part payment" }]} />
      {partial && <AmountField label="Received now (₹)" value={amount} onChange={setAmount} />}
    </Form>
  );
}

function PaymentForm({ policies, forPolicyId = "" }: { policies: PolicyWithDetails[]; forPolicyId?: string }) {
  const [newPaymentId] = useState(newId);
  const [policyId, setPolicyId] = useState(forPolicyId);
  const [amount, setAmount] = useState("");
  const [dueDate, setDueDate] = useState("");
  const [alreadyPaid, setAlreadyPaid] = useState(false);
  const [paidOn, setPaidOn] = useState(dayInIndia());

  async function save(signal: AbortSignal) {
    const amountDue = parseRupees(amount);
    if (!policyId) throw new Error("Choose a policy.");
    if (amountDue === null) throw new Error(AMOUNT_HELP);
    const checked = checkPayment({
      amount_due: amountDue,
      due_date: dueDate || null,
      status: alreadyPaid ? "paid" : "pending",
      amount_paid: alreadyPaid ? amountDue : 0,
      paid_on: alreadyPaid ? paidOn || null : null,
    });
    if ("problems" in checked) throw new Error(Object.values(checked.problems)[0]);

    const input: PaymentInput = {
      policy_id: policyId,
      amount_due: amountDue,
      due_date: dueDate,
      ...(alreadyPaid ? { status: "paid", amount_paid: amountDue, paid_on: paidOn } : { status: "pending" }),
    };
    await createPayment(newPaymentId, input, signal);
  }

  return (
    <Form saveLabel="Create payment" onSave={save} below={!forPolicyId && <AddService />}>
      <ChoiceField
        label="Policy"
        choices={policies.map((policy) => ({
          id: policy.id,
          label: `${policy.clients.name} - ${policyLabel(policy)}`,
          detail: policyDetail(policy),
        }))}
        emptyText="There are no policies yet. Add the policy first."
        value={policyId}
        onChange={setPolicyId}
      />
      <AmountField label="Amount due (₹)" value={amount} onChange={setAmount} />
      <DateField label="Due date" value={dueDate} onChange={setDueDate} />
      <SwitchField label="Already paid" value={alreadyPaid} onChange={setAlreadyPaid} />
      {alreadyPaid ? <DateField label="Paid on" value={paidOn} onChange={setPaidOn} /> : null}
    </Form>
  );
}
