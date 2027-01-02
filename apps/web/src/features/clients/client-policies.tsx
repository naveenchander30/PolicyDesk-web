import Link from "next/link";
import { dayInIndia, formatDate, formatDay } from "@policydesk/shared/dates";
import { graceOf } from "@policydesk/shared/grace";
import { formatRupees } from "@policydesk/shared/money";
import { amountOwed, paymentState } from "@policydesk/shared/payment-status";
import { currentPayment, dueInWords, policyFacts, rosetteInWords } from "@policydesk/shared/rosette";
import { TEXTS } from "@policydesk/shared/texts";
import { Rosette } from "@/components/rosette";
import { MarkPaidButton } from "@/features/payments/mark-paid-button";
import { GraceNote } from "@/features/policies/grace-note";
import { frequencyText } from "@/features/policies/instalment-words";
import { PolicyWithHistory } from "@/features/policies/policy.types";

// A monthly policy collects dozens of payments. The policy's own page has them all.
const MOST_ROWS = 5;

type ClientPoliciesProps = {
  policies: PolicyWithHistory[];
  clientId: string;
};

/** Every policy of a client, with its drawing, what is still to pay and what was paid before. */
export function ClientPolicies({ policies, clientId }: ClientPoliciesProps) {
  const today = dayInIndia();

  return (
    <section>
      <div className="section-heading">
        <h2>Policies</h2>
        <Link href={`/clients/${clientId}/policies/new`} className="button button-secondary">Add policy</Link>
      </div>
      {policies.length === 0 && <p className="quiet">No policies yet.</p>}
      {policies.some((policy) => graceOf(policy, policy.payments, today).state !== "fine") && (
        <p className="grace-help">
          How long a premium can be paid late: {TEXTS.grace.help} You can enter other days on each policy, under Edit.
        </p>
      )}
      {policies.map((policy) => (
        <ClientPolicy key={policy.id} policy={policy} today={today} />
      ))}
    </section>
  );
}

function ClientPolicy({ policy, today }: { policy: PolicyWithHistory; today: string }) {
  const { id, payments, frequency, policy_number, clients: client, insurance_types: type } = policy;
  const current = currentPayment(payments);
  const facts = policyFacts(payments, frequency, today, current);
  const words = rosetteInWords(facts, current, today);

  const open = payments
    .filter((payment) => payment.status !== "paid")
    .sort((a, b) => (a.due_date ?? "9999").localeCompare(b.due_date ?? "9999"));
  const paid = payments
    .filter((payment) => payment.status === "paid")
    .sort((a, b) => (b.paid_on ?? "").localeCompare(a.paid_on ?? ""));
  const hasMore = open.length > MOST_ROWS || paid.length > MOST_ROWS;

  return (
    <article className="client-policy" aria-labelledby={`policy-${id}`}>
      <div className="client-policy-drawing">
        <Rosette facts={facts} typeName={type.name} size={250} draws />
      </div>

      <div className="client-policy-facts">
        <h3 id={`policy-${id}`}>{type.name}</h3>
        <i>{[policy.insurers?.name, policy_number, policy.billing_mode === "once" ? "one payment" : frequencyText(frequency)?.toLowerCase(), policy.status === "inactive" && "inactive"].filter(Boolean).join(", ")}</i>
        <p className="rosette-words">
          <b>{words.years}</b> {words.ring}
        </p>
        <GraceNote policyId={id} grace={graceOf(policy, payments, today)} isShort />
        <div className="panel-actions">
          <Link href={`/policies/${id}`} className="button button-secondary">View policy</Link>
          <Link href={`/policies/${id}/edit`} className="button button-secondary">Edit</Link>
        </div>
      </div>

      <div className="client-policy-payments">
        {open.length > 0 && (
          <>
            <h4>To pay</h4>
            <ul className="history">
              {open.slice(0, MOST_ROWS).map((payment) => {
                const isLate = paymentState(payment, today) === "overdue";
                return (
                  <li key={payment.id}>
                    <i className={isLate ? "is-late" : undefined}>{dueInWords(payment.due_date, today)}</i>
                    <b>{payment.amount_due ? formatRupees(amountOwed(payment)) : "No amount"}</b>
                    <MarkPaidButton payment={payment} clientName={client.name} isQuiet={!isLate} />
                  </li>
                );
              })}
            </ul>
          </>
        )}

        <h4>Paid before</h4>
        {paid.length === 0 && <p>Nothing is recorded yet.</p>}
        <ul className="history">
          {paid.slice(0, MOST_ROWS).map((payment) => (
            <li key={payment.id}>
              {payment.paid_on ? (
                <span title={formatDate(payment.paid_on)}>
                  {payment.paid_on.slice(0, 4)} <i>{formatDay(payment.paid_on)}</i>
                </span>
              ) : (
                <i>Day not recorded</i>
              )}
              <b>{formatRupees(payment.amount_paid || payment.amount_due)}</b>
            </li>
          ))}
        </ul>
        {hasMore && <Link href={`/policies/${id}`}>All {payments.length} payments</Link>}
      </div>
    </article>
  );
}
