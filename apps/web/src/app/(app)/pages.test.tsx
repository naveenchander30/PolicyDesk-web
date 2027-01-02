import { render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "@/components/toast-context";
import { fetchClients } from "@/features/clients/client.queries.server";
import { fetchAllPolicies } from "@/features/policies/policy.queries.server";
import { fakeDataApi, uuid } from "@/test/fake-data-api";
import EditClientPage from "./clients/[id]/edit/page";
import ClientPage from "./clients/[id]/page";
import NewPolicyPage from "./clients/[id]/policies/new/page";
import EditInsuranceTypePage from "./insurance-types/[id]/edit/page";
import EditPolicyPage from "./policies/[id]/edit/page";
import PolicyPage from "./policies/[id]/page";
import RenewPolicyPage from "./policies/[id]/renew/page";
import NewPaymentPage from "./policies/[id]/payments/new/page";

vi.mock("next/headers", () => ({ cookies: async () => ({ getAll: () => [] }), headers: async () => new Headers() }));
vi.mock("next/navigation", async (original) => ({
  ...(await original<object>()),
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() })
}));

const asha = {
  id: uuid(1),
  name: "Asha",
  phone: "98765 43210",
  email: null,
  notes: null,
  created_at: "2026-12-14T19:00:00Z"
};

const motor = {
  id: uuid(10),
  client_id: asha.id,
  insurance_type_id: uuid(20),
  policy_number: "POL-1",
  premium_amount: 150000,
  due_date: "2027-03-04",
  signed_on: "2026-03-05",
  expires_on: null,
  frequency: "yearly",
  status: "active",
  created_at: "2026-03-05T06:00:00Z",
  clients: { id: asha.id, name: "Asha", phone: asha.phone },
  insurance_types: { name: "Motor" },
  payments: []
};

const book = () => ({
  clients: [asha],
  policies: [motor],
  payments: [] as Record<string, unknown>[],
  insurance_types: [{ id: uuid(20), name: "Motor" }],
  insurers: [] as Record<string, unknown>[],
  families: [] as Record<string, unknown>[],
  policy_files: [] as Record<string, unknown>[],
  client_permissions: [] as Record<string, unknown>[],
  channel_connections: [] as Record<string, unknown>[]
});

const of = (id: string, query: { payments?: string } = {}) => ({ params: Promise.resolve({ id }), searchParams: Promise.resolve(query) });
const show = (page: React.ReactNode) => render(<ToastProvider>{page}</ToastProvider>);

describe("pages", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe.each([
    ["client", ClientPage],
    ["edit client", EditClientPage],
    ["add policy", NewPolicyPage],
    ["policy", PolicyPage],
    ["edit policy", EditPolicyPage],
    ["add payment", NewPaymentPage],
    ["edit service type", EditInsuranceTypePage]
  ])("%s", (_name, Page) => {
    it.each([uuid(404), "not-a-uuid"])("is not found when there is no record %s", async (id) => {
      fakeDataApi(book());
      await expect(Page(of(id))).rejects.toThrow("NEXT_HTTP_ERROR_FALLBACK;404");
    });

    it("fails, instead of claiming that the record is missing, when the database cannot be read", async () => {
      const failure = { code: "57014", message: "canceling statement due to statement timeout" };
      fakeDataApi(book()).failure = { status: 500, body: JSON.stringify(failure) };
      await expect(Page(of(uuid(1)))).rejects.toMatchObject(failure);
    });
  });

  it("does not offer to renew a policy that is renewed already, and leads to the next one", async () => {
    const old = { ...motor, expires_on: "2026-12-31", renews_policy_id: null };
    fakeDataApi({ ...book(), policies: [old, { ...motor, id: uuid(11), policy_number: "POL-2", renews_policy_id: motor.id }] });
    show(await PolicyPage(of(motor.id)));
    expect(screen.queryByRole("link", { name: /^Renew$/ })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Renewed: see POL-2" })).toHaveAttribute("href", `/policies/${uuid(11)}`);

    show(await RenewPolicyPage(of(motor.id)));
    expect(screen.getByText(/POL-1 was renewed already/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Create policy" })).not.toBeInTheDocument();
  });

  it("shows on a client's page what is owed, and never a payment that is marked as paid", async () => {
    const payments = [
      { id: uuid(31), status: "paid", amount_due: 15000, amount_paid: 0 },
      { id: uuid(32), status: "pending", amount_due: 15000, amount_paid: 5000 },
      { id: uuid(33), status: "pending", amount_due: 2500.5, amount_paid: null }
    ];
    const home = { ...motor, id: uuid(11), policy_number: null, premium_amount: null, insurance_types: { name: "Home" } };
    const api = fakeDataApi({ ...book(), policies: [{ ...motor, payments }, { ...home, payments: [] }] });
    show(await ClientPage(of(asha.id)));

    const summary = screen.getByRole("table");
    expect(within(summary).getAllByRole("columnheader").map((th) => th.textContent)).toEqual([
      "Policy #", "Type", "Premium", "Total due", "Paid", "Remaining"
    ]);
    expect(within(summary).getAllByRole("row").slice(1).map((row) => row.textContent)).toEqual([
      "POL-1MotorPOL-1, ₹5,000 paid₹1,50,000₹32,500.50₹5,000₹12,500.50",
      "—Home₹0 paid—₹0₹0₹0"
    ]);
    expect(screen.getByText("Total remaining: ₹12,500.50")).toBeInTheDocument();
    // Half past midnight on the 15th in India.
    expect(screen.getByText("15 Dec 2026")).toBeInTheDocument();
    // One request for the client, one for all policies with their payments, one for the family, and two about messages.
    expect(api.requests.map((request) => request.table).sort()).toEqual([
      "channel_connections", "client_permissions", "clients", "families", "policies"
    ]);
    expect(screen.getByRole("button", { name: "Message Asha on WhatsApp" })).toBeInTheDocument();
    // Without a connected number there is no chat to open.
    expect(screen.queryByRole("button", { name: "Open chat" })).not.toBeInTheDocument();
  });

  it("shows the dates of a policy that are known", async () => {
    fakeDataApi(book());
    show(await PolicyPage(of(motor.id)));

    expect(screen.queryByText("First instalment")).not.toBeInTheDocument();
    expect(screen.queryByText("Signed")).not.toBeInTheDocument();
    expect(screen.queryByText("Expires")).not.toBeInTheDocument();
  });

  it("draws a policy on its page, with the latest payment first", async () => {
    const paid = (year: number) => ({
      id: uuid(year), policy_id: motor.id, due_date: `${year}-03-04`, paid_on: `${year}-03-01`, amount_due: 100, amount_paid: 100, status: "paid"
    });
    const open = { ...paid(2027), paid_on: null, amount_paid: 0, status: "pending" };
    fakeDataApi({ ...book(), payments: [paid(2025), open, paid(2026)] });
    show(await PolicyPage(of(motor.id)));

    expect(screen.getByText(/2 years paid/)).toBeInTheDocument();
    const dates = screen.getAllByRole("row").slice(1).map((row) => within(row).getAllByRole("cell")[0].textContent);
    expect(dates).toEqual(["4 Mar 2027", "4 Mar 2026", "4 Mar 2025"]);
  });

  it("reads every client and policy when there are more than 1,000", async () => {
    const many = Array.from({ length: 2345 }, (_, i) => ({ id: uuid(i), created_at: "2026-01-01T00:00:00Z" }));
    fakeDataApi({ clients: many, policies: many });

    for (const fetchAll of [fetchClients, fetchAllPolicies]) {
      const ids = (await fetchAll()).map((row) => row.id);
      expect(new Set(ids).size).toBe(2345);
      expect(ids).toHaveLength(2345);
    }
  });
});
