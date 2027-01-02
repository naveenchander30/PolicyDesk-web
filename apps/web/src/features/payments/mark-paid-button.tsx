"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { useToast } from "@/components/toast-context";
import { dayInIndia } from "@policydesk/shared/dates";
import { errorMessage } from "@policydesk/shared/errors";
import { amountOwed } from "@policydesk/shared/payment-status";
import { formatRupees } from "@policydesk/shared/money";
import { whyNotMarked, whyNotUndone } from "@policydesk/shared/payment-changes";
import { wasRefused } from "@policydesk/shared/safe-save";
import { markPaymentPaid, undoMarkPaid } from "./payment.queries";
import { Payment } from "./payment.types";

export interface MarkPaidButtonProps {
  payment: Payment;
  clientName: string;
  /** Outlined, for payments that are not late yet. */
  isQuiet?: boolean;
  /** The id of the text that says which payment this is, for lists with many of these buttons. */
  describedBy?: string;
  /** Called when the button is pressed, before anything is saved. */
  onStart?: () => void;
  /** Called as soon as it is saved, before the page has been refreshed. */
  onPaid?: () => void;
  onUndone?: () => void;
}

export function MarkPaidButton({ payment, clientName, isQuiet, describedBy, onStart, onPaid, onUndone }: MarkPaidButtonProps) {
  const router = useRouter();
  const { addToast } = useToast();
  // Stays true until the refreshed page is on screen, so the button cannot be pressed twice.
  const [isSaving, startSaving] = useTransition();

  // Without an amount there is nothing to record as received.
  if (payment.status === "paid" || !payment.amount_due) return null;

  const what = `${formatRupees(amountOwed(payment))} from ${clientName}`;

  function handleMarkPaid() {
    onStart?.();
    startSaving(async () => {
      const paidOn = dayInIndia();
      try {
        const outcome = await markPaymentPaid(payment, paidOn);
        if (outcome.state === "saved") {
          onPaid?.();
          addToast(`Marked ${what} as paid.`, "success", { label: "Undo", onClick: () => handleUndo(paidOn) });
        } else {
          addToast(whyNotMarked(outcome, payment), "info");
        }
        router.refresh();
      } catch (error) {
        addToast(
          wasRefused(error)
            ? `Could not mark ${what} as paid. ${errorMessage(error)}`
            : `Not sure whether ${what} was marked as paid. ${errorMessage(error)} Pressing "Mark paid" again is safe.`,
          "error"
        );
      }
    });
  }

  async function handleUndo(paidOn: string) {
    try {
      const outcome = await undoMarkPaid(payment, paidOn);
      // "already": the answer to an earlier try was lost.
      if (outcome.state === "saved" || outcome.state === "already") {
        onUndone?.();
        addToast(`Undone. ${what} is unpaid again.`, "success");
      } else {
        addToast(whyNotUndone(outcome), "info");
      }
      router.refresh();
    } catch (error) {
      const text = wasRefused(error) ? `Could not undo. ${what} is still marked as paid.` : `Not sure whether ${what} is unpaid again.`;
      addToast(`${text} ${errorMessage(error)}`, "error", {
        label: "Try again",
        onClick: () => handleUndo(paidOn)
      });
    }
  }

  return (
    <button
      className={isQuiet ? "button button-secondary" : "button"}
      onClick={handleMarkPaid}
      disabled={isSaving}
      aria-describedby={describedBy}
    >
      {isSaving ? "Saving..." : "Mark paid"}
    </button>
  );
}
