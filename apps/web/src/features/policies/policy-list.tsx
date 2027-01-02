import Link from "next/link";
import { dayInIndia } from "@policydesk/shared/dates";
import { ListSearch } from "@/components/list-search";
import { Pager } from "@/components/pager";
import { Rosette } from "@/components/rosette";
import { SearchProblem } from "@/components/search-problem";
import { DueCells } from "@/features/payments/due-cells";
import { addressOf } from "@/lib/list-page";
import { frequencyText } from "./instalment-words";
import { fetchPolicyPage, type ListedPolicy } from "./policy-page.server";

/** All policies with their drawings, whatever is late first. */
export async function PolicyList({ query, page: requested }: { query: string; page: number }) {
  const found = await fetchPolicyPage({ query, page: requested }).catch((error) => {
    if (!query) throw error;
    console.error("The search for policies failed:", error);
    return null;
  });
  const today = dayInIndia();

  if (found?.total === 0 && !query) {
    return (
      <div className="empty-state">
        <p>No policies yet. Bring them from Excel, or add them from a client&apos;s page.</p>
        <div className="panel-actions">
          <Link href="/import" className="button">Import your Excel file</Link>
          <Link href="/clients" className="button button-secondary">View clients</Link>
        </div>
      </div>
    );
  }

  return (
    <>
      <div className="list-toolbar">
        <ListSearch label="Search company, ID, client, number or type" />
        <div className="list-actions">
          <Link href="/import" className="button button-secondary">Import</Link>
          <a href="/api/export?table=policies" className="button button-secondary" download>Export</a>
        </div>
      </div>

      {!found && <SearchProblem />}
      {found?.total === 0 && <div className="empty-state"><p>No policy fits &quot;{query}&quot;.</p></div>}
      {found && found.total > 0 && (
        <>
          <p className="result-count" role="status">
            Showing {found.first}-{found.first + found.policies.length - 1} of {found.total.toLocaleString("en-IN")} policies.
            {found.hasMore && " Type more to narrow it down."}
          </p>
          <div className="table-wrap">
            <table className="rows">
              <thead>
                <tr>
                  <th><span className="visually-hidden">Drawing</span></th>
                  <th>Policy</th>
                  <th>Paid</th>
                  <th>Next payment</th>
                  <th className="amount">Premium</th>
                </tr>
              </thead>
              <tbody>
                {found.policies.map((policy) => <PolicyRow key={policy.id} policy={policy} today={today} />)}
              </tbody>
            </table>
          </div>
          <Pager page={found.page} lastPage={found.lastPage} hrefOf={(page) => addressOf("/policies", { q: query, page })} />
        </>
      )}
    </>
  );
}

function PolicyRow({ policy, today }: { policy: ListedPolicy; today: string }) {
  const { id, clients, insurance_types, policy_number, vehicle_number, facts, frequency, premium_amount, due, status } = policy;
  return (
    <tr>
      <td className="row-mark"><span><Rosette facts={facts} typeName={insurance_types.name} size={44} /></span></td>
      <td className="row-name long-text">
        <Link href={`/policies/${id}`}>{clients.name}</Link>
        <i>{[clients.customer_id, policy.insurers?.name, insurance_types.name, policy_number, vehicle_number, status === "inactive" && "inactive"].filter(Boolean).join(", ")}</i>
      </td>
      <td className="is-wide">{frequencyText(frequency) ?? "—"}</td>
      <DueCells due={due} today={today} amount={premium_amount ?? null} />
    </tr>
  );
}
