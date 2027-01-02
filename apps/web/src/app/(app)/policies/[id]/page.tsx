import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { addDays, dayInIndia, formatDate } from "@policydesk/shared/dates";
import { graceOf } from "@policydesk/shared/grace";
import { formatRupees } from "@policydesk/shared/money";
import { currentPayment, policyFacts, rosetteInWords } from "@policydesk/shared/rosette";
import { Rosette } from "@/components/rosette";
import { fetchRates } from "@/features/commission/commission";
import { rateFor } from "@/features/commission/commission-words";
import { PolicyCommission } from "@/features/commission/policy-commission";
import { OwnMessageButton } from "@/features/messages/own-message-button";
import { fetchPaymentsByPolicy } from "@/features/payments/payment.queries.server";
import { PaymentHistory } from "@/features/payments/payment-history";
import { PaymentList } from "@/features/payments/payment-list";
import { GraceNote } from "@/features/policies/grace-note";
import { frequencyText } from "@/features/policies/instalment-words";
import { previewInstalments } from "@/features/policies/instalments";
import { MissedPayments } from "@/features/policies/missed-payments";
import { PolicyDocuments } from "@/features/policies/policy-documents";
import { fetchPolicyFiles } from "@/features/policies/policy-files";
import { fetchFollower, fetchPolicy } from "@/features/policies/policy.queries.server";
import { paymentsToMention, toRemindNow } from "@policydesk/shared/own-message";
import { lastDueDay } from "@/lib/reminders/reminder-rules";
import { createServerSupabaseClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Policy" };

export default async function PolicyDetailPage({
  params
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const policy = await fetchPolicy(id);
  if (!policy) notFound();

  const supabase = await createServerSupabaseClient();
  const [payments, files, rates, preview, follower] = await Promise.all([
    fetchPaymentsByPolicy(id),
    fetchPolicyFiles(supabase, id),
    // Commission is only of interest to agents who keep their insurers here.
    policy.insurer_id ? fetchRates(supabase) : [],
    policy.missed_from ? previewInstalments(supabase, { id }) : null,
    fetchFollower(id)
  ]);
  const today = dayInIndia();
  const current = currentPayment(payments);
  const facts = policyFacts(payments, policy.frequency, today, current);
  const words = rosetteInWords(facts, current, today);

  const grace = graceOf(policy, payments, today);
  const canRenew = !follower && policy.status === "active" && policy.expires_on && policy.expires_on <= addDays(today, 45);
  const day = (value: string | null | undefined) => value && formatDate(value);
  const once = policy.billing_mode === "once";
  const optional = [
    ["Company", policy.insurers?.name],
    ["Customer ID", policy.clients.customer_id],
    ["Vehicle", policy.vehicle_number],
    [once ? "Service date" : "Starts", day(policy.starts_on)],
    ["Ends", day(policy.expires_on)],
    ["Last premium", day(policy.last_premium_on)],
    ["Days to pay late", policy.grace_days?.toString()]
  ] as const;

  return (
    <div className="policy-page">
      <Link href={`/clients/${policy.client_id}`} className="back-link">
        &larr; Back to client
      </Link>

      <div className="policy-head">
        <Rosette facts={facts} typeName={policy.insurance_types.name} size={300} draws />

        <div>
          <h1>{once ? policy.insurance_types.name : "Policy"} {policy.policy_number || "details"}</h1>
          <p className="rosette-words">
            <b>{words.years}</b> {words.ring}
          </p>
          {!once && <GraceNote policyId={id} grace={grace} />}
          <div className="panel-actions">
            <OwnMessageButton client={policy.clients} payments={toRemindNow(paymentsToMention(policy, payments), lastDueDay())} />
            <Link href={`/policies/${id}/edit`} className="button button-secondary">Edit policy</Link>
            {follower && <Link href={`/policies/${follower.id}`} className="button button-secondary">Renewed: see {follower.policy_number || "the next policy"}</Link>}
            {canRenew && <Link href={`/policies/${id}/renew`} className="button button-secondary">Renew</Link>}
          </div>

          <dl className="client-facts">
            <div>
              <dt>Client</dt>
              <dd><Link href={`/clients/${policy.client_id}`}>{policy.clients.name}</Link></dd>
            </div>
            <div>
              <dt>Service type</dt>
              <dd>{policy.insurance_types.name}</dd>
            </div>
            <div>
              <dt>{once ? "Amount" : "Premium"}</dt>
              <dd>{formatRupees(policy.premium_amount)}</dd>
            </div>
            <div>
              <dt>Frequency</dt>
              <dd>{once ? "Once" : frequencyText(policy.frequency) ?? "—"}{policy.auto_instalments && ", created by PolicyDesk"}</dd>
            </div>
            {optional.map(([name, value]) => value && (
              <div key={name}>
                <dt>{name}</dt>
                <dd>{value}</dd>
              </div>
            ))}
            <div>
              <dt>Status</dt>
              <dd>{policy.status === "inactive" ? "Inactive" : "Active"}</dd>
            </div>
          </dl>
        </div>
      </div>

      <section>
        <div className="section-heading">
          <h2>Payments</h2>
          <Link href={`/policies/${id}/payments/new`} className="button button-secondary">Add payment</Link>
        </div>
        {preview && <MissedPayments policyId={id} missed={preview.missed} />}
        <PaymentList payments={payments} policy={policy} />
        <PaymentHistory policyId={id} payments={payments} />
      </section>
      <PolicyDocuments policyId={id} files={files} />
      {!once && policy.insurers && <PolicyCommission policyId={id} insurerName={policy.insurers.name} rate={rateFor(rates, policy)} />}
    </div>
  );
}
