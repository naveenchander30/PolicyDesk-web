import { dayInIndia } from "@policydesk/shared/dates";
import { errorMessage } from "@policydesk/shared/errors";
import { amountOwed } from "@policydesk/shared/payment-status";
import { formatRupees } from "@policydesk/shared/money";
import { isSamePayment, whyNotChanged, whyNotMarked, whyNotUndone } from "@policydesk/shared/payment-changes";
import type { PaymentFacts } from "@policydesk/shared/payment-correction";
import { wasRefused } from "@policydesk/shared/safe-save";
import { type Notice, useNotices } from "@/components/notices";
import { addMissedInstalments } from "@/features/policies/instalments";
import { withinLimit } from "@/lib/within-limit";
import { markPaymentAsPaid, undoMarkAsPaid } from "./payment.queries";
import { deletePayment, restorePayment, undoCorrection } from "./payment-corrections";
import { paymentInWords } from "./payment-words";
import { PaidScreen } from "./paid-screen";
import { Payment } from "./payment.types";

/** Marks payments as paid, takes corrections back and deletes payments, one at a time, and offers to undo it. */
export function usePaymentChanges() {
  const { savingId, save } = useNotices();

  function markPaid(payment: Payment, client: string) {
    const what = `${formatRupees(amountOwed(payment))} from ${client}`;
    const paidOn = dayInIndia();

    save(payment.id, async () => {
      try {
        const { outcome, moment } = await withinLimit((signal) => markPaymentAsPaid(payment, paidOn, signal));
        if (outcome.state !== "saved") return { text: whyNotMarked(outcome, payment) };
        const undo = () => undoPaid(payment, what, paidOn);
        return {
          text: `Marked ${what} as paid.`,
          undo,
          cover: moment && ((onDone) => <PaidScreen what={what} {...moment} onUndo={undo} onDone={onDone} />),
        };
      } catch (error) {
        const text = wasRefused(error)
          ? `Could not mark ${what} as paid. ${errorMessage(error)}`
          : `Not sure whether ${what} was marked as paid. ${errorMessage(error)} Pressing "Mark paid" again is safe.`;
        return { text };
      }
    });
  }

  function undoPaid(payment: Payment, what: string, paidOn: string) {
    save(payment.id, async () => {
      try {
        const outcome = await withinLimit((signal) => undoMarkAsPaid(payment, paidOn, signal));
        // "already": the answer to an earlier try was lost.
        const isUndone = outcome.state === "saved" || outcome.state === "already";
        return { text: isUndone ? `Undone. ${what} is unpaid again.` : whyNotUndone(outcome) };
      } catch (error) {
        const text = wasRefused(error)
          ? `Could not undo. ${what} is still marked as paid. ${errorMessage(error)}`
          : `Not sure whether ${what} is unpaid again. ${errorMessage(error)} Pressing "Undo" again is safe.`;
        return { text, undo: () => undoPaid(payment, what, paidOn) };
      }
    });
  }

  /**
   * Everything below can be done twice without harm, so a failure only offers another try. `unsure` is said when no
   * answer came.
   */
  function saveOrRetry(id: string, said: { failed: string; unsure: string }, change: (signal: AbortSignal) => Promise<Notice>) {
    save(id, () =>
      withinLimit(change).catch((error) => ({
        text: `${wasRefused(error) ? said.failed : said.unsure} ${errorMessage(error)}`,
        retry: () => saveOrRetry(id, said, change),
      })),
    );
  }

  /** Says that the form has saved a correction, and offers to take it back. */
  function corrected(before: Payment, input: PaymentFacts) {
    // Without a change, "Undo" would take back an earlier one.
    if (isSamePayment(before, input)) return;
    save(before.id, async () => ({ text: "Payment corrected.", undo: () => undoCorrected(before, input) }));
  }

  function undoCorrected(before: Payment, input: PaymentFacts) {
    const said = { failed: "Not undone.", unsure: "Not sure whether it was undone." };
    saveOrRetry(before.id, said, async (signal) => {
      const outcome = await undoCorrection(before, input, signal);
      const isUndone = outcome.state === "saved" || outcome.state === "already";
      return { text: isUndone ? "Undone. The payment is as before." : whyNotUndone(outcome) };
    });
  }

  function remove(seen: Payment) {
    const what = paymentInWords(seen);
    const said = { failed: `${what} was not deleted.`, unsure: `Not sure whether ${what} was deleted.` };
    saveOrRetry(seen.id, said, async (signal) => {
      const outcome = await deletePayment(seen, signal);
      // Still there as it was: another device deleted it and brought it back at the same time. Trying again is safe.
      if (outcome.state === "already") throw new Error("Please try again.");
      if (outcome.state === "changed") return { text: whyNotChanged(outcome, seen) };
      return { text: `Deleted ${what}.`, undo: () => bringBack(seen) };
    });
  }

  function bringBack(payment: Payment) {
    const what = paymentInWords(payment);
    const said = { failed: `${what} was not brought back.`, unsure: `Not sure whether ${what} is back.` };
    saveOrRetry(payment.id, said, async (signal) => ({
      text: (await restorePayment(payment.id, signal)) ? `${what} is back.` : "This payment is there already.",
    }));
  }

  /** The payments of the time in which a policy was paused. */
  function addMissed(policyId: string) {
    const said = { failed: "Nothing was added.", unsure: "Not sure whether the payments were added." };
    saveOrRetry(policyId, said, async (signal) => {
      const added = await addMissedInstalments(policyId, signal);
      return { text: added === 1 ? "Added 1 payment." : `Added ${added} payments.` };
    });
  }

  return { savingId, markPaid, corrected, remove, bringBack, addMissed };
}
