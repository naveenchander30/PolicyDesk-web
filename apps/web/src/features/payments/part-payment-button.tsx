"use client";

import { useRouter } from "next/navigation";
import { type FormEvent, useRef, useState } from "react";
import { AmountField } from "@/components/amount-field";
import { useToast } from "@/components/toast-context";
import { formatDate } from "@policydesk/shared/dates";
import { errorMessage } from "@policydesk/shared/errors";
import { formatRupees } from "@policydesk/shared/money";
import { factsOf, partPayment, whyNotChanged } from "@policydesk/shared/payment-changes";
import { amountOwed } from "@policydesk/shared/payment-status";
import { setPaid } from "./payment.queries";
import type { Payment } from "./payment.types";

export function PartPaymentButton({ payment, client }: { payment: Payment; client: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [amount, setAmount] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const { addToast } = useToast();
  const router = useRouter();
  const balance = amountOwed(payment);
  if (!balance) return null;

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      const after = partPayment(payment, amount);
      const result = await setPaid(payment.id, factsOf(payment), after);
      if (result.state === "saved") {
        addToast(`Part payment recorded. ${formatRupees(amountOwed(after))} left from ${client}.`, "success");
      } else {
        addToast(result.state === "already" ? "This amount is already recorded." : whyNotChanged(result, payment), "info");
      }
      dialog.current?.close();
      router.refresh();
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button type="button" className="quiet-button" onClick={() => {
        setAmount("");
        setError("");
        dialog.current?.showModal();
      }}>Part payment</button>
      <dialog ref={dialog} aria-label="Part payment">
        <form onSubmit={submit}>
          <h2>Part payment</h2>
          <p>{client} · {formatRupees(balance)} left · Due {formatDate(payment.due_date)}</p>
          <AmountField label="Received now (₹)" name="receipt" value={amount} onChange={setAmount} disabled={busy} error={error} />
          <div className="form-actions">
            <button type="submit" disabled={busy}>Save part payment</button>
            <button type="button" disabled={busy} onClick={() => dialog.current?.close()}>Cancel</button>
          </div>
        </form>
      </dialog>
    </>
  );
}
