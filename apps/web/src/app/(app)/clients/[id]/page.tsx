import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { formatDate } from "@policydesk/shared/dates";
import { formatRupees } from "@policydesk/shared/money";
import { amountOwed, paymentState } from "@policydesk/shared/payment-status";
import { fetchClient } from "@/features/clients/client.queries.server";
import { ClientPaymentSummary } from "@/features/clients/client-payment-summary";
import { ClientPolicies } from "@/features/clients/client-policies";
import { fetchFamilies } from "@/features/clients/families";
import { FamilySection } from "@/features/clients/family-section";
import { fetchPermission } from "@/features/messages/message.queries.server";
import { OwnMessageButton } from "@/features/messages/own-message-button";
import { PermissionStatus } from "@/features/messages/permission-form";
import { StartChatButton } from "@/features/messages/start-chat-button";
import { fetchPoliciesByClient } from "@/features/policies/policy.queries.server";
import { byDueDate, paymentsToMention, toRemindNow } from "@policydesk/shared/own-message";
import { lastDueDay } from "@/lib/reminders/reminder-rules";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { fetchConnection } from "@/lib/whatsapp/connection";

export const metadata: Metadata = { title: "Client" };

export default async function ClientDetailPage({
  params
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const client = await fetchClient(id);
  if (!client) notFound();

  const supabase = await createServerSupabaseClient();
  const [policies, permission, connection, families] = await Promise.all([
    fetchPoliciesByClient(id),
    fetchPermission(id),
    fetchConnection(supabase),
    fetchFamilies(supabase)
  ]);
  const openPayments = policies.flatMap((policy) => paymentsToMention(policy, policy.payments)).sort(byDueDate);
  const late = policies
    .flatMap((policy) => policy.payments)
    .filter((payment) => paymentState(payment) === "overdue")
    .reduce((sum, payment) => sum + amountOwed(payment), 0);

  return (
    <div className="client-page">
      <Link href="/clients" className="back-link">&larr; Back to clients</Link>
      <div className="client-heading">
        <div>
          <h1>{client.name}</h1>
          {late > 0 && <p className="client-late">{formatRupees(late)} late</p>}
        </div>
        <div className="panel-actions">
          <OwnMessageButton client={client} payments={toRemindNow(openPayments, lastDueDay())} />
          {connection && <StartChatButton clientId={id} />}
          <Link href={`/clients/${id}/edit`} className="button button-secondary">
            Edit client
          </Link>
        </div>
      </div>

      <dl className="client-facts">
        <div>
          <dt>Phone</dt>
          <dd>{client.phone}</dd>
        </div>
        {client.customer_id && <div><dt>Customer ID</dt><dd>{client.customer_id}</dd></div>}
        <div>
          <dt>Email</dt>
          <dd>{client.email || "—"}</dd>
        </div>
        <div>
          <dt>Added</dt>
          <dd>{formatDate(client.created_at)}</dd>
        </div>
        <div>
          <dt>Notes</dt>
          <dd>{client.notes || "—"}</dd>
        </div>
      </dl>

      <ClientPolicies policies={policies} clientId={id} />
      <ClientPaymentSummary policies={policies} />
      <FamilySection client={client} families={families} />

      <section>
        <div className="section-heading">
          <h2>WhatsApp messages</h2>
        </div>
        <PermissionStatus clientId={id} permission={permission} />
      </section>
    </div>
  );
}
