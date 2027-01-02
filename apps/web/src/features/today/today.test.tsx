import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import TodayPage from "@/app/(app)/today/page";
import { ToastProvider } from "@/components/toast-context";
import { fakeDataApi, uuid } from "@/test/fake-data-api";
import { instalmentsReady } from "@/features/policies/instalments-ready.server";
import { getToday } from "./today-queries.server";

const refresh = vi.fn();
vi.mock("next/headers", () => ({ cookies: async () => ({ getAll: () => [] }), headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
// These load their own data and have their own tests.
vi.mock("@/features/policies/renewal-line", () => ({ RenewalLine: () => null }));
vi.mock("@/features/policies/instalments-ready.server", () => ({ instalmentsReady: vi.fn(async () => true) }));
vi.mock("@/features/reminders/reminder-line", () => ({ ReminderLine: () => null, ReminderLineLoading: () => null }));

const asha = { id: uuid(1), name: "Asha" };
const ravi = { id: uuid(2), name: "Ravi" };
const history = [2023, 2024, 2025].map((year) => ({
  id: uuid(year), status: "paid", due_date: `${year}-12-20`, paid_on: `${year}-12-19`
}));

function unpaid(id: number, due_date: string | null, client = asha, amount_due: number | null = 12000) {
  const payment = { id: uuid(id), policy_id: uuid(10), status: "pending", due_date, amount_due, amount_paid: 0, paid_on: null };
  return {
    ...payment,
    policies: {
      id: uuid(10),
      client_id: client.id,
      policy_number: "POL-1",
      frequency: "yearly",
      clients: client,
      insurance_types: { name: "Motor" },
      payments: [...history, payment]
    }
  };
}

const paid = { id: uuid(90), status: "paid", due_date: "2026-12-01", paid_on: "2026-12-01", amount_due: 5, amount_paid: 5 };
const book = (payments: Record<string, unknown>[], clients: Record<string, unknown>[] = [asha, ravi]) =>
  fakeDataApi({ clients, policies: [{ status: "active" }], payments });

const show = async () => {
  const page = await TodayPage();
  return render(<ToastProvider>{page}</ToastProvider>);
};
const panel = () => screen.getByRole("complementary");
const chosen = () => within(panel()).getByRole("heading").textContent;

describe("Today", () => {
  beforeEach(() => {
    refresh.mockReset();
    // Half past midnight on 28 December 2026 in India. In UTC it is still the 27th.
    vi.useFakeTimers({ now: new Date("2026-12-27T19:00:00Z"), toFake: ["Date"] });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("sorts payments into late, this week and later, by the day in India", async () => {
    book([
      unpaid(1, "2020-01-01"),
      unpaid(2, "2026-12-27", ravi),
      unpaid(3, "2026-12-28"),
      unpaid(4, "2027-01-04"),
      unpaid(5, "2027-01-05"),
      unpaid(6, "2027-01-27"),
      unpaid(7, "2027-01-28"),
      unpaid(8, null),
      paid
    ]);
    const { groups, lateClients } = await getToday();

    expect(groups.map(({ key, rows }) => [key, rows.map(({ payment }) => payment.id)])).toEqual([
      ["late", [uuid(1), uuid(2)]],
      ["week", [uuid(3), uuid(4)]],
      ["later", [uuid(5), uuid(6)]]
    ]);
    expect(lateClients).toBe(2);
  });

  it("adds up every late payment beyond 1,000, but reads only the first 50 in full", async () => {
    const api = book(Array.from({ length: 2345 }, (_, i) => unpaid(i + 1, "2025-06-01", { id: uuid(i % 700), name: "Asha" }, 100)));
    const { groups, lateClients, ribbon } = await getToday();

    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ key: "late", count: 2345, owed: 234_500 });
    expect(groups[0].rows).toHaveLength(50);
    expect(lateClients).toBe(700);
    expect(ribbon.words).toContain("₹2,34,500 is late");
    // Three for the sums and one for each part of the list.
    expect(api.requests).toHaveLength(6);
  });

  it("puts whoever can still pay in time first, even when others are late for longer", async () => {
    const late = (id: number, due_date: string, terms: object) => {
      const payment = unpaid(id, due_date);
      return { ...payment, policy_id: uuid(100 + id), policies: { ...payment.policies, id: uuid(100 + id), ...terms } };
    };
    const life = { insurance_types: { name: "Life", category: "life" } };
    book([
      late(1, "2025-06-01", life),
      late(2, "2026-09-01", {}),
      late(3, "2026-12-01", life),
      late(4, "2026-12-26", { ...life, grace_days: 5 }),
      late(5, "2026-12-27", { insurance_types: { name: "Motor", category: "motor" } })
    ]);
    await show();

    const rows = within(screen.getByRole("region", { name: "Late" })).getAllByRole("listitem").map((row) => row.querySelector(".due-when")!.textContent);
    expect(rows).toEqual([
      "27 days late3 days left to pay late",
      "2 days late3 days left to pay late",
      "118 days late",
      "1 day lateusually no extra time",
      "575 days lateextra time is over"
    ]);
    expect(screen.getByText(/^The most urgent first\. These are the usual rules in India, and no promise of cover/)).toBeInTheDocument();
    expect(panel()).toHaveTextContent("Usually 3 days left to pay, until 31 Dec 2026.");
  });

  it("waits for the instalments of today before it reads payments", async () => {
    const api = book([]);
    let finish = () => {};
    vi.mocked(instalmentsReady).mockImplementationOnce(() => new Promise((resolve) => { finish = () => resolve("ready"); }));
    const reading = getToday();
    await Promise.resolve();
    expect(api.requests).toEqual([]);
    finish();
    await reading;
    expect(api.requests).not.toEqual([]);
  });

  it("sends the ribbon one sum for everything before its first day", async () => {
    book([unpaid(1, "2020-01-01"), unpaid(2, "2024-01-01"), unpaid(3, "2026-12-20")]);
    const { ribbon } = await getToday();
    expect(ribbon.days).toEqual([{ day: "2026-11-27", amount: 24000 }, { day: "2026-12-20", amount: 12000 }]);
  });

  it("fails instead of looking empty", async () => {
    book([]).failure = { status: 500, body: '{"code":"XX000","message":"out of memory"}' };
    await expect(TodayPage()).rejects.toBeDefined();
  });

  it("says in the headline what is late, from how many clients, and what comes next", async () => {
    book([unpaid(1, "2026-12-20"), unpaid(2, "2026-12-21"), unpaid(3, "2026-12-30", ravi, 25000)]);
    await show();

    const headline = screen.getByRole("heading", { level: 1 });
    expect(headline).toHaveTextContent("₹24,000 late");
    expect(headline.nextSibling).toHaveTextContent("from 1 client.₹25,000 more by 4 Jan.");
    expect(screen.getByRole("img", { name: /^Money due by day\. ₹24,000 is late/ })).toBeInTheDocument();
  });

  it("says when nothing is late, without the colour of late payments", async () => {
    book([unpaid(3, "2026-12-30")]);
    await show();

    const headline = screen.getByRole("heading", { level: 1 });
    expect(headline).toHaveTextContent("Nothing late");
    expect(headline.querySelector(".is-late")).toBeNull();
    expect(headline.nextSibling).toHaveTextContent("₹12,000 due by 4 Jan.");
    expect(screen.queryByRole("heading", { name: "Late" })).not.toBeInTheDocument();
  });

  it("shows a new agent where to begin", async () => {
    book([], []);
    await show();

    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("No clients yet");
    expect(screen.getByRole("link", { name: "Add client" })).toHaveAttribute("href", "/clients/new");
    expect(screen.getByRole("link", { name: "Add service type" })).toHaveAttribute("href", "/insurance-types/new");
  });

  it("says so when no payment is coming up", async () => {
    book([paid]);
    await show();
    expect(screen.getByText(/No payment is due in the next 30 days/)).toBeInTheDocument();
    expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
  });

  it("leads to all late payments when there are more than it shows", async () => {
    book(Array.from({ length: 51 }, (_, i) => unpaid(i + 1, "2026-12-01")));
    await show();
    expect(screen.getByRole("link", { name: "All late payments" })).toHaveAttribute("href", "/payments?view=overdue");
    expect(screen.getByText(/The first 50 of 51/)).toBeInTheDocument();
  });

  it("explains the policy of the payment that is chosen", async () => {
    book([unpaid(1, "2026-12-22"), unpaid(2, "2027-01-02", ravi, 8000)]);
    await show();
    expect(chosen()).toBe("Asha");
    expect(panel()).toHaveTextContent("3 years paid, one band each. The open ring is ₹12,000, 6 days late.");

    const ravisRow = screen.getByRole("button", { name: /^Ravi/ });
    await userEvent.click(ravisRow);
    expect(ravisRow).toHaveAttribute("aria-pressed", "true");
    expect(chosen()).toBe("Ravi");
    expect(panel()).toHaveTextContent("The open ring is ₹8,000, due 2 Jan 2027.");
  });

  it("closes the ring in the panel when a payment is marked as paid, and opens it again with Undo", async () => {
    const api = book([unpaid(1, "2026-12-22"), unpaid(2, "2026-12-23", ravi)]);
    const { rerender } = await show();

    const row = screen.getByRole("button", { name: /^Ravi/ }).closest("li")!;
    await userEvent.click(within(row).getByRole("button", { name: "Mark paid" }));
    expect(refresh).toHaveBeenCalledTimes(1);
    rerender(<ToastProvider>{await TodayPage()}</ToastProvider>);

    // Its row is gone, but the panel still shows it, with a fourth year.
    expect(screen.queryByRole("button", { name: /^Ravi/ })).not.toBeInTheDocument();
    expect(chosen()).toBe("Ravi");
    expect(panel()).toHaveTextContent("4 years paid, one band each. The outer ring is closed: ₹12,000 is paid.");
    expect(panel().querySelector(".closes")).toBeInTheDocument();
    expect(within(panel()).queryByRole("button", { name: "Mark paid" })).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(api.tables.payments[1]).toMatchObject({ status: "pending", paid_on: null }));
    rerender(<ToastProvider>{await TodayPage()}</ToastProvider>);
    expect(chosen()).toBe("Ravi");
    expect(panel()).toHaveTextContent("3 years paid, one band each. The open ring is ₹12,000, 5 days late.");
  });

  it("does not leave the keyboard at the top of the page after a payment is marked as paid", async () => {
    book([unpaid(1, "2026-12-22"), unpaid(2, "2026-12-23", ravi)]);
    const { rerender } = await show();
    const row = screen.getByRole("button", { name: /^Asha/ }).closest("li")!;
    within(row).getByRole("button", { name: "Mark paid" }).focus();
    await userEvent.keyboard("{Enter}");
    await screen.findByText(/^Marked/);
    rerender(<ToastProvider>{await TodayPage()}</ToastProvider>);

    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Late" }));
  });
});
