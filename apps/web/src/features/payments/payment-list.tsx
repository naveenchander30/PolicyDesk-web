import Link from "next/link";
import { formatDate } from "@policydesk/shared/dates";
import { formatRupees } from "@policydesk/shared/money";
import { OwnMessageButton } from "@/features/messages/own-message-button";
import { paymentsToMention } from "@policydesk/shared/own-message";
import { DeletePaymentButton } from "./delete-payment-button";
import { PartPaymentButton } from "./part-payment-button";
import { MarkPaidButton } from "./mark-paid-button";
import { paymentState } from "@policydesk/shared/payment-status";
import { PolicyOfClient } from "@/features/policies/policy.types";
import { Payment } from "./payment.types";
import { paymentInWords } from "./payment-words";

export interface PaymentListProps {
  payments: Payment[];
  policy: PolicyOfClient;
}

export function PaymentList({ payments, policy }: PaymentListProps) {
  const client = policy.clients;
  if (payments.length === 0) return <p className="quiet">No payments recorded yet.</p>;

  return (
    <div className="table-wrap">
      <table className="rows with-many-actions">
        <thead>
          <tr>
            <th>Due date</th>
            <th>Status</th>
            <th className="amount">Amount due</th>
            <th className="amount">Received</th>
            <th>Actions</th>
          </tr>
        </thead>
        <tbody>
          {payments.map((payment) => {
            const state = paymentState(payment);
            return (
              <tr key={payment.id}>
                <td className="row-name">{payment.due_date ? formatDate(payment.due_date) : "No due date"}</td>
                <td className="row-note">
                  <span className={`payment-status status-${state}`}>
                    {state}{payment.paid_on && ` on ${formatDate(payment.paid_on)}`}
                  </span>
                </td>
                <td className="row-amount amount">{formatRupees(payment.amount_due)}</td>
                <td className="is-wide amount">{formatRupees(payment.amount_paid || null)}</td>
                <td className="actions">
                  <MarkPaidButton payment={payment} clientName={client.name} isQuiet={state !== "overdue"} />
                  <PartPaymentButton payment={payment} client={client.name} />
                  {state !== "paid" && (
                    <OwnMessageButton client={client} payments={paymentsToMention(policy, [payment])} isShort />
                  )}
                  <Link href={`/policies/${policy.id}/payments/${payment.id}/edit`} aria-label={`Edit ${paymentInWords(payment)}`}>Edit</Link>
                  <DeletePaymentButton payment={payment} />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
