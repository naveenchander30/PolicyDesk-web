import type { SupabaseClient } from "@supabase/supabase-js";
import { dayInIndia } from "@policydesk/shared/dates";
import { type Field, FIELDS, type ImportKind } from "@policydesk/shared/import-fields";
import { TEXTS } from "@policydesk/shared/texts";
import { fetchAllRows, fetchOne } from "@/lib/database";
import { cut } from "@/lib/text";
import { writeCsv } from "@/lib/tables/csv";
import type { WrittenCell, WrittenTable } from "@/lib/tables/table";
import { writeXlsx } from "@/lib/tables/xlsx";

type Text = string | null;
type ClientRow = { id: string; customer_id: Text; name: string; phone: string; email: Text; notes: Text };
type PolicyRow = {
  id: string; policy_number: Text; vehicle_number: Text; signed_on: Text; starts_on: Text; expires_on: Text; last_premium_on: Text; premium_amount: number | null;
  frequency: keyof typeof TEXTS.frequency | null; due_date: Text; status: keyof typeof TEXTS.policyStatus | null;
  clients: ClientRow; insurance_types: { name: string }; insurers: { name: string } | null;
};
type PaymentRow = {
  id: string; amount_due: number | null; amount_paid: number | null; due_date: Text; paid_on: Text;
  status: keyof typeof TEXTS.paymentStatus;
  policies: Pick<PolicyRow, "id" | "policy_number" | "clients" | "insurance_types">;
};

const day = (value: Text): WrittenCell => (value ? { day: value } : null);

const clientCells = (client: ClientRow) => ({
  clientName: client.name, phone: client.phone, email: client.email, notes: client.notes, clientId: client.id
});

const CELLS = {
  clients: clientCells,
  policies: (policy: PolicyRow) => ({
    ...clientCells(policy.clients),
    insuranceType: policy.insurance_types.name,
    policyNumber: policy.policy_number,
    insurer: policy.insurers?.name,
    vehicleNumber: policy.vehicle_number,
    signedOn: day(policy.signed_on),
    startsOn: day(policy.starts_on),
    expiresOn: day(policy.expires_on),
    premium: policy.premium_amount,
    frequency: policy.frequency && TEXTS.frequency[policy.frequency],
    dueDate: day(policy.due_date),
    lastPremiumOn: day(policy.last_premium_on),
    policyStatus: TEXTS.policyStatus[policy.status ?? "active"],
    policyId: policy.id
  }),
  payments: (payment: PaymentRow) => ({
    ...clientCells(payment.policies.clients),
    insuranceType: payment.policies.insurance_types.name,
    policyNumber: payment.policies.policy_number,
    dueDate: day(payment.due_date),
    amountDue: payment.amount_due,
    paymentStatus: TEXTS.paymentStatus[payment.status],
    amountPaid: payment.amount_paid,
    paidOn: day(payment.paid_on),
    policyId: payment.policies.id,
    paymentId: payment.id
  })
};

function table<Row>(kind: ImportKind, rows: Row[], cellsOf: (row: Row) => Partial<Record<Field, WrittenCell>>, clientOf: (row: Row) => ClientRow): WrittenTable {
  return {
    name: kind[0].toUpperCase() + kind.slice(1),
    // The agent's own customer ID is only for reading here. The import does not take it back.
    headings: [...FIELDS[kind].map((field) => TEXTS.importFields[field]), TEXTS.services.customerId],
    rows: rows.map((row) => {
      const cells = cellsOf(row);
      return [...FIELDS[kind].map((field) => cells[field] ?? null), clientOf(row).customer_id];
    })
  };
}

const CLIENT = "id, customer_id, name, phone, email, notes";

/** Everything of an agent, or of one client, in tables that the import reads back. */
export async function exportTables(
  supabase: SupabaseClient,
  kinds: ImportKind[],
  clientId: string | null
): Promise<WrittenTable[]> {
  const read = {
    clients: async () =>
      table("clients", await fetchAllRows<ClientRow>((from, to) => {
        const query = supabase.from("clients").select(CLIENT, { count: "exact" });
        return (clientId ? query.eq("id", clientId) : query).order("name").order("id").range(from, to);
      }), CELLS.clients, (client) => client),
    policies: async () =>
      table("policies", await fetchAllRows<PolicyRow>((from, to) => {
        const query = supabase.from("policies").select(`*, clients(${CLIENT}), insurance_types(name), insurers(name)`, { count: "exact" });
        return (clientId ? query.eq("client_id", clientId) : query).order("created_at").order("id").range(from, to);
      }), CELLS.policies, (policy) => policy.clients),
    payments: async () =>
      table("payments", await fetchAllRows<PaymentRow>((from, to) => {
        const query = supabase
          .from("payments")
          .select(`*, policies!inner(id, policy_number, clients(${CLIENT}), insurance_types(name))`, { count: "exact" });
        return (clientId ? query.eq("policies.client_id", clientId) : query).order("due_date").order("id").range(from, to);
      }), CELLS.payments, (payment) => payment.policies.clients)
  };
  // One after the other: when one cannot be read, the rest is not asked for.
  const tables: WrittenTable[] = [];
  for (const kind of kinds) tables.push(await read[kind]());
  return tables;
}

export type ExportFile = { bytes: Uint8Array<ArrayBuffer>; name: string; type: string };

/** Null when there is no such client. A CSV file holds one table, an Excel file all of them. */
export async function exportFile(
  supabase: SupabaseClient,
  { format, kind, clientId }: { format: "xlsx" | "csv"; kind: ImportKind | null; clientId: string | null }
): Promise<ExportFile | null> {
  let about = "";
  if (clientId) {
    const client = await fetchOne<{ name: string }>(supabase.from("clients").select("name").eq("id", clientId).maybeSingle());
    if (!client) return null;
    about = `-${cut(client.name.replace(/[^\p{L}\p{M}\p{N}]+/gu, "-"), 60)}`;
  }
  const kinds: ImportKind[] = kind ? [kind] : ["clients", "policies", "payments"];
  const tables = await exportTables(supabase, kinds, clientId);
  const name = `policydesk${about}${kind ? `-${kind}` : ""}-${dayInIndia()}.${format}`;
  return format === "csv"
    ? { bytes: writeCsv(tables[0]), name, type: "text/csv; charset=utf-8" }
    : { bytes: writeXlsx(tables), name, type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" };
}
