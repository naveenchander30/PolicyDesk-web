import Link from "next/link";
import { dayInIndia } from "@policydesk/shared/dates";
import { ListSearch } from "@/components/list-search";
import { Pager } from "@/components/pager";
import { Rosette } from "@/components/rosette";
import { SearchProblem } from "@/components/search-problem";
import { DueCells } from "@/features/payments/due-cells";
import { addressOf } from "@/lib/list-page";
import { type ClientSort, fetchClientPage, type ListedClient } from "./client-page.server";

const SORTS: { sort: ClientSort; label: string }[] = [
  { sort: "due", label: "What is due" },
  { sort: "name", label: "Name" },
  { sort: "newest", label: "Newest" }
];
const MOST_MARKS = 4;

type ClientListProps = { query: string; sort: ClientSort; page: number; startsWithSearch?: boolean };

/** All clients with their policies as small drawings and what each has to pay next. */
export async function ClientList({ query, sort, page: requested, startsWithSearch }: ClientListProps) {
  const found = await fetchClientPage({ query, sort, page: requested }).catch((error) => {
    // Without a search there is nothing else to show, and the page says why.
    if (!query) throw error;
    console.error("The search for clients failed:", error);
    return null;
  });
  const today = dayInIndia();

  if (found?.total === 0 && !query) return <NoClients />;

  return (
    <>
      <div className="list-toolbar">
        <ListSearch label="Search name, ID, phone, policy, vehicle" startsWithSearch={startsWithSearch} />
        <div className="list-actions">
          <Link href="/import" className="button button-secondary">Import</Link>
          <a href="/api/export?table=clients" className="button button-secondary" download>Export</a>
          <Link href="/clients/new" className="button">Add client</Link>
        </div>
      </div>

      {!found && <SearchProblem />}
      {found?.total === 0 && <div className="empty-state"><p>No client, policy or vehicle fits &quot;{query}&quot;.</p></div>}
      {found && found.total > 0 && (
        <>
          <div className="list-order">
            {!query && (
              <nav className="view-tabs" aria-label="Order of the list">
                {SORTS.map(({ sort: other, label }) => (
                  <Link key={other} href={addressOf("/clients", { sort: other === "due" ? undefined : other })} aria-current={other === sort ? "true" : undefined}>
                    {label}
                  </Link>
                ))}
              </nav>
            )}
            <p className="result-count" role="status">
              Showing {found.first}-{found.first + found.clients.length - 1} of {found.total.toLocaleString("en-IN")} clients.
              {found.total > found.lastPage * 25 && " Type more to narrow it down."}
            </p>
          </div>

          <div className="table-wrap">
            <table className="rows">
              <thead>
                <tr>
                  <th><span className="visually-hidden">Drawings of the policies</span></th>
                  <th>Client</th>
                  <th>Policies</th>
                  <th>Next payment</th>
                  <th className="amount">To pay</th>
                </tr>
              </thead>
              <tbody>
                {found.clients.map((client) => <ClientRow key={client.id} client={client} today={today} />)}
              </tbody>
            </table>
          </div>
          <Pager page={found.page} lastPage={found.lastPage} hrefOf={(page) => addressOf("/clients", { q: query, sort: sort === "due" ? undefined : sort, page })} />
        </>
      )}
    </>
  );
}

function ClientRow({ client, today }: { client: ListedClient; today: string }) {
  const { id, name, phone, policies, found, due } = client;
  return (
    <tr>
      <td className="row-mark">
        <span>
          {policies.slice(0, MOST_MARKS).map((policy, i) => (
            <span key={policy.id} className={i > 0 ? "is-wide" : undefined}>
              <Rosette facts={policy.facts} typeName={policy.typeName} size={44} />
            </span>
          ))}
        </span>
      </td>
      <td className="row-name long-text">
        <Link href={`/clients/${id}`}>{name}</Link>
        {client.customer_id && <i>{client.customer_id}</i>}
        <i className="is-wide">{phone}</i>
        {found.map((policy) => (
          <Link key={policy.id} className="found-policy" href={`/policies/${policy.id}`}>
            {[`${policy.insurance_type} policy ${policy.policy_number ?? ""}`.trim(), policy.vehicle_number].filter(Boolean).join(", ")}
          </Link>
        ))}
      </td>
      <td className="is-wide long-text">{typesInWords(policies)}</td>
      <DueCells due={due} today={today} what={policies.length > 0 ? typesInWords(policies) : undefined} />
    </tr>
  );
}

/** "Motor, 2 Health" */
function typesInWords(policies: ListedClient["policies"]): string {
  const counts = new Map<string, number>();
  policies.forEach(({ typeName }) => counts.set(typeName, (counts.get(typeName) ?? 0) + 1));
  return [...counts].map(([type, count]) => (count > 1 ? `${count} ${type}` : type)).join(", ") || "None yet";
}

function NoClients() {
  return (
    <div className="empty-state">
      <h2>No clients yet</h2>
      <p>If your clients are in an Excel file, bring them all at once. You see everything before it is saved.</p>
      <div className="panel-actions">
        <Link href="/import" className="button">Import your Excel file</Link>
        <Link href="/clients/new" className="button button-secondary">Add client</Link>
      </div>
    </div>
  );
}
