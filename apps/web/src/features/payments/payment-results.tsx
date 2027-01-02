import Link from "next/link";
import { formatDate } from "@policydesk/shared/dates";
import { formatRupees } from "@policydesk/shared/money";
import { Pager } from "@/components/pager";
import { OwnMessageButton } from "@/features/messages/own-message-button";
import { paymentsToMention } from "@policydesk/shared/own-message";
import { PartPaymentButton } from "./part-payment-button";
import { MarkPaidButton } from "./mark-paid-button";
import { amountOwed, paymentState } from "@policydesk/shared/payment-status";
import { fetchPaymentPage } from "./payment.queries.server";
import { PaymentView } from "./payment.types";
import { paymentInWords } from "./payment-words";

const EMPTY_TEXT: Record<PaymentView, string> = {
  unpaid: "No payments are waiting to be paid.",
  overdue: "No payments are overdue.",
  paid: "No payments have been marked as paid yet."
};

export async function PaymentResults({ view, page: requestedPage, query = "" }: { query?: string; view: PaymentView; page: number }) {
  const { payments, total, first, page, lastPage } = await fetchPaymentPage(view, requestedPage, query);

  if (total === 0 && query) return <p role="status">No payments match your search.</p>;
  if (total === 0) {
    return (
      <div className="empty-state">
        <p>{EMPTY_TEXT[view]} Add a policy or service with an amount to schedule a payment.</p>
        <Link href="/policies" className="button">View policies</Link>
      </div>
    );
  }

  return (
    <>
      <div className="list-toolbar">
        <p className="result-count">
          Showing {first}-{first + payments.length - 1} of {total}
        </p>
        <div className="list-actions">
          <Link href="/due" className="button button-secondary">Print or send a list</Link>
          <a href="/api/export?table=payments" className="button button-secondary" download>Export</a>
        </div>
      </div>

      <div className="table-wrap">
        <table className="rows">
          <thead>
            <tr>
              <th>Client</th>
              <th>Service</th>
              <th>Due date</th>
              <th className="amount">{view === "paid" ? "Received" : "Balance"}</th>
              <th>Status</th>
              {view === "paid" && <th>Paid on</th>}
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {payments.map((payment) => {
              const { clients: client, ...policy } = payment.policies;
              const state = paymentState(payment);
              return (
                <tr key={payment.id}>
                  <td className="row-name long-text">
                    <Link href={`/clients/${client.id}`}>{client.name}</Link>
                    {client.customer_id && <i>{client.customer_id}</i>}
                  </td>
                  <td className="is-wide long-text">
                    <Link href={`/policies/${policy.id}`}>
                      {policy.insurance_types.name} {policy.policy_number}
                      {policy.insurers?.name && <i>{policy.insurers.name}</i>}
                    </Link>
                  </td>
                  <td className="row-note">
                    <span className="is-narrow">{policy.insurance_types.name}, {view === "paid" ? "paid " : ""}</span>
                    <span className={state === "overdue" ? "is-late" : undefined}>
                      <span className={view === "paid" ? "is-wide" : undefined}>{formatDate(payment.due_date)}</span>
                      {view === "paid" && <span className="is-narrow">{formatDate(payment.paid_on)}</span>}
                    </span>
                  </td>
                  <td className="row-amount amount">{formatRupees(view === "paid" ? payment.amount_paid || payment.amount_due : payment.amount_due ? amountOwed(payment) : null)}</td>
                  <td className="is-wide">
                    <span className={`payment-status status-${state}`}>{state}</span>
                    {state !== "paid" && !!payment.amount_paid && <small> · {formatRupees(payment.amount_paid)} received</small>}
                  </td>
                  {view === "paid" && <td className="is-wide">{formatDate(payment.paid_on)}</td>}
                  <td className="actions">
                    {view === "paid" ? (
                      <Link href={`/policies/${policy.id}/payments/${payment.id}/edit`} aria-label={`Edit ${client.name}, ${paymentInWords(payment)}`}>
                        Edit
                      </Link>
                    ) : (
                      <>
                        <MarkPaidButton payment={payment} clientName={client.name} isQuiet={state !== "overdue"} />
                        <PartPaymentButton payment={payment} client={client.name} />
                        <span className="is-wide">
                          <OwnMessageButton client={client} payments={paymentsToMention(policy, [payment])} isShort />
                        </span>
                      </>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <Pager page={page} lastPage={lastPage} hrefOf={(number) => `/payments?view=${view}&page=${number}${query ? `&q=${encodeURIComponent(query)}` : ""}`} />
    </>
  );
}
