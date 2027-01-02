import { render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "@/components/toast-context";
import { fakeDataApi, uuid } from "@/test/fake-data-api";
import { PaymentResults } from "./payment-results";
import { PaymentView } from "./payment.types";

vi.mock("next/headers", () => ({ cookies: async () => ({ getAll: () => [] }), headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

function payment(id: number, client: string, facts: object) {
  return {
    id: uuid(id),
    policy_id: uuid(100 + id),
    amount_due: 15000,
    amount_paid: 0,
    paid_on: null,
    status: "pending",
    policies: {
      id: uuid(100 + id),
      policy_number: `POL-${id}`,
      clients: { id: uuid(200 + id), name: client, phone: "98765 43210" },
      insurance_types: { name: "Motor" }
    },
    ...facts
  };
}

const book = [
  payment(1, "Due later", { due_date: "2027-01-10" }),
  payment(2, "No due date", { due_date: null }),
  payment(3, "Late", { due_date: "2026-12-01" }),
  payment(4, "Very late", { due_date: "2025-03-01" }),
  payment(5, "Due today", { due_date: "2026-12-22" }),
  payment(6, "Paid long ago", { due_date: "2025-01-01", status: "paid", paid_on: "2025-01-02" }),
  payment(7, "Paid lately", { due_date: "2026-01-01", status: "paid", paid_on: "2026-12-20" }),
  payment(8, "Paid, no date", { due_date: "2024-01-01", status: "paid", paid_on: null })
];

async function show(view: PaymentView, page = 1) {
  render(<ToastProvider>{await PaymentResults({ view, page })}</ToastProvider>);
}

const clients = () =>
  [...screen.getByRole("table").querySelectorAll("tbody td:first-child")].map((cell) => cell.textContent);

describe("PaymentResults", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date("2026-12-22T06:00:00Z"), toFake: ["Date"] });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("lists what is unpaid, oldest due date first and without a due date last", async () => {
    fakeDataApi({ payments: book });
    await show("unpaid");

    expect(clients()).toEqual(["Very late", "Late", "Due today", "Due later", "No due date"]);
    expect(screen.getAllByText(/^(overdue|pending|paid)$/).map((status) => status.textContent)).toEqual([
      "overdue", "overdue", "pending", "pending", "pending"
    ]);
    expect(screen.getAllByRole("button", { name: "Mark paid" })).toHaveLength(5);
  });

  it("shows for paid payments what was received", async () => {
    fakeDataApi({ payments: [payment(1, "Less", { status: "paid", paid_on: "2026-12-20", amount_paid: 14950 }), payment(2, "No amount", { status: "paid", paid_on: "2026-12-19", amount_paid: null })] });
    await show("paid");
    expect(screen.getByText("₹14,950")).toBeInTheDocument();
    expect(screen.getByText("₹15,000")).toBeInTheDocument();
  });

  it("lists only what is late as overdue", async () => {
    fakeDataApi({ payments: book });
    await show("overdue");
    expect(clients()).toEqual(["Very late", "Late"]);
  });

  it("lists what is paid, latest first, with a way to correct it", async () => {
    fakeDataApi({ payments: book });
    await show("paid");
    expect(clients()).toEqual(["Paid lately", "Paid long ago", "Paid, no date"]);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Edit Paid lately, ₹15,000 due 1 Jan 2026" })).toHaveAttribute(
      "href", `/policies/${uuid(107)}/payments/${uuid(7)}/edit`
    );
  });

  it("links each row to its client and policy, and shows rupees and dates in words", async () => {
    fakeDataApi({ payments: [book[2]] });
    await show("unpaid");

    const row = within(screen.getAllByRole("row")[1]);
    expect(row.getByRole("link", { name: "Late" })).toHaveAttribute("href", `/clients/${uuid(203)}`);
    expect(row.getByRole("link", { name: "Motor POL-3" })).toHaveAttribute("href", `/policies/${uuid(103)}`);
    expect(row.getByText("₹15,000")).toBeInTheDocument();
    expect(row.getByText("1 Dec 2026")).toBeInTheDocument();
    expect(row.getByRole("button", { name: "Message Late on WhatsApp" })).toBeInTheDocument();
  });

  it("shows 50 per page, and the last page when asked for one past the end", async () => {
    const late = Array.from({ length: 84 }, (_, i) => payment(i + 1, `Client ${i + 1}`, { due_date: "2026-12-01" }));
    fakeDataApi({ payments: late });

    await show("overdue", 9);

    expect(screen.getByText("Showing 51-84 of 84")).toBeInTheDocument();
    expect(screen.getByText("Page 2 of 2")).toBeInTheDocument();
    expect(clients()[0]).toBe("Client 51");
    expect(clients()).toHaveLength(34);
    expect(screen.getByRole("link", { name: "‹ Prev" })).toHaveAttribute("href", "/payments?view=overdue&page=1");
    expect(screen.queryByRole("link", { name: "Next ›" })).not.toBeInTheDocument();
  });

  it.each([
    ["unpaid", /no payments are waiting/i],
    ["overdue", /no payments are overdue/i],
    ["paid", /no payments have been marked as paid/i]
  ] as const)("says when there is nothing %s and where payments are added", async (view, text) => {
    fakeDataApi({ payments: [] });
    await show(view, 3);
    expect(screen.getByText(text)).toHaveTextContent("Add a policy or service with an amount to schedule a payment.");
  });
});
