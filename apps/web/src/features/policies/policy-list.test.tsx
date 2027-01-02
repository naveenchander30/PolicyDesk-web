import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeDataApi, uuid } from "@/test/fake-data-api";
import { PolicyList } from "./policy-list";

vi.mock("next/headers", () => ({ cookies: async () => ({ getAll: () => [] }), headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/policies",
  useSearchParams: () => new URLSearchParams()
}));

function policy(n: number, client: string, type: string, due_date: string | null) {
  const payment = {
    id: uuid(300 + n), policy_id: uuid(n), status: "pending", due_date, paid_on: null, amount_due: 900, amount_paid: 0, policies: { client_id: uuid(100 + n) }
  };
  return {
    id: uuid(n), client_id: uuid(100 + n), policy_number: `POL-${n}`, premium_amount: 12400, frequency: "half_yearly", status: "active",
    clients: { id: uuid(100 + n), name: client }, insurance_types: { name: type }, payments: due_date ? [payment] : []
  };
}

const found = (n: number, name: string, policies: object[] = []) => ({ id: uuid(100 + n), name, phone: "1", email: null, policies, total: 1 });

let api: ReturnType<typeof fakeDataApi>;
const fill = (policies: ReturnType<typeof policy>[]) => {
  api.tables = { policies, payments: policies.flatMap(({ payments }) => payments) };
};
const show = async (query = "", page = 1) => render(await PolicyList({ query, page }));
const rows = () => screen.getAllByRole("row").slice(1);
const names = () => rows().map((row) => row.querySelector(".row-name > a")!.textContent);

describe("PolicyList", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date("2026-12-28T06:00:00Z"), toFake: ["Date"] });
    api = fakeDataApi({});
    fill([
      policy(1, "Asha Rao", "Motor", null),
      policy(2, "Imran Khan", "Health", "2027-01-10"),
      policy(3, "Meera Shah", "Life", "2026-12-20")
    ]);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("shows what is late first, and each policy in one row that opens it", async () => {
    await show();
    expect(names()).toEqual(["Meera Shah", "Imran Khan", "Asha Rao"]);
    expect(rows()[0]).toHaveTextContent("Life, POL-3Half-yearly8 days late₹12,400");
    expect(screen.getByRole("link", { name: "Meera Shah" })).toHaveAttribute("href", `/policies/${uuid(3)}`);
  });

  it("finds all policies of a client, but only the ones that fit when it was searched for a number", async () => {
    api.functions.search_clients = () => [found(1, "Asha Rao")];
    const { unmount } = await show("asha");
    expect(names()).toEqual(["Asha Rao"]);
    unmount();

    api.tables.policies.push({ ...policy(4, "Imran Khan", "Motor", null), client_id: uuid(102) });
    api.functions.search_clients = () => [found(2, "Imran Khan", [{ id: uuid(2), policy_number: "POL-2" }])];
    await show("pol-2");
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toHaveTextContent("Health, POL-2");
  });

  it("finds policies by their type, which the search for clients does not know", async () => {
    api.functions.search_clients = () => [];
    await show("heal");
    expect(names()).toEqual(["Imran Khan"]);
  });

  it("shows 25 on a page and keeps the search in the links", async () => {
    fill(Array.from({ length: 60 }, (_, i) => policy(i + 1, `Client ${i}`, "Motor", null)));
    api.functions.search_clients = () => [];
    await show("motor", 2);
    expect(rows()).toHaveLength(25);
    expect(screen.getByRole("status")).toHaveTextContent("Showing 26-50 of 60 policies.");
    expect(screen.getByRole("link", { name: "Next ›" })).toHaveAttribute("href", "/policies?q=motor&page=3");
  });

  it("says that nothing fits, that the search failed, and that there is nothing yet", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    api.functions.search_clients = () => [];
    const nothing = await show("nobody");
    expect(screen.getByText('No policy fits "nobody".')).toBeInTheDocument();
    nothing.unmount();

    api.failure = { status: 500, body: '{"code":"XX000","message":"out of memory"}' };
    const failed = await show("nobody");
    expect(screen.getByRole("alert")).toHaveTextContent("The search did not work.");
    failed.unmount();

    api.failure = null;
    fill([]);
    await show();
    expect(screen.getByRole("link", { name: "View clients" })).toHaveAttribute("href", "/clients");
    expect(screen.getByText(/Open a client to add a policy/)).toBeInTheDocument();
  });
});
