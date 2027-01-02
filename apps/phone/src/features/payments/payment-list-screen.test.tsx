import { act, fireEvent, screen } from "@testing-library/react-native";
import { FlatList } from "react-native";
import {
  breakDown, loseAnswers, openApp, openTab, pass, press, repair, sentWith, tables, useTestApp,
} from "../test-app";

const policies = { policy_number: "POL-1", insurance_types: { name: "Motor" }, clients: { name: "Asha" } };

const payment = (id: string, due_date: string | null, other = {}) => ({
  id,
  policy_id: "p1",
  due_date,
  amount_due: 12000,
  amount_paid: 0,
  paid_on: null,
  status: "pending",
  policies,
  ...other,
});

const paid = (id: string, paid_on: string) => payment(id, "2026-11-01", { status: "paid", amount_paid: 12000, paid_on });

const shownDates = () => screen.queryAllByText(/^(Due|Paid) \d|^No due date/).map((line) => line.props.children);

async function openList() {
  await openApp();
  await openTab("Payments");
}

describe("payment list", () => {
  useTestApp();

  it("shows the oldest debts first, and each view its own payments", async () => {
    tables.payments = [
      payment("a", null),
      payment("b", "2027-01-15"),
      paid("c", "2026-12-01"),
      payment("d", "2026-12-15"),
      payment("e", "2026-12-23"),
      paid("f", "2026-12-12"),
    ];
    await openList();
    expect(shownDates()).toEqual(["Due 15 Dec 2026", "Due 23 Dec 2026", "Due 15 Jan 2027", "No due date"]);
    expect(screen.getAllByText("Asha")).toHaveLength(4);
    expect(screen.getAllByText("Motor POL-1")).toHaveLength(4);
    expect(screen.getAllByText("₹12,000")).toHaveLength(4);

    await press("Overdue");
    expect(shownDates()).toEqual(["Due 15 Dec 2026"]);

    await press("Paid");
    expect(shownDates()).toEqual(["Paid 12 Dec 2026", "Paid 1 Dec 2026"]);
    expect(screen.queryByText("Mark paid")).toBeNull();
  });

  it("shows what was received for a paid payment, and what is due for others", async () => {
    tables.payments = [
      payment("a", "2026-12-15", { amount_paid: 2000 }),
      { ...paid("b", "2026-12-12"), amount_paid: 3000 },
      { ...paid("c", "2026-12-11"), amount_due: 700, amount_paid: 0 },
    ];
    await openList();
    expect(screen.getByText("₹10,000")).toBeTruthy();

    await press("Paid");
    expect(screen.getByText("₹3,000")).toBeTruthy();
    expect(screen.queryByText("₹10,000")).toBeNull();
    // A payment from before the rules, without an amount received.
    expect(screen.getByText("₹700")).toBeTruthy();
  });

  it("marks a payment as paid with status, amount and date, and puts all three back with Undo", async () => {
    tables.payments = [payment("a", "2026-12-15", { amount_paid: 2000 })];
    await openList();
    await press("Mark paid");

    expect(sentWith("PATCH")).toEqual([
      expect.objectContaining({
        params: expect.objectContaining({ id: "eq.a", status: "eq.pending" }),
        body: { status: "paid", amount_paid: 12000, paid_on: "2026-12-23" },
      }),
    ]);
    expect(screen.getByText("Marked ₹10,000 from Asha as paid.")).toBeTruthy();
    expect(shownDates()).toEqual([]);

    await press("Undo");
    expect(sentWith("PATCH")[1]).toMatchObject({
      params: { id: "eq.a", status: "eq.paid", amount_paid: "eq.12000", paid_on: "eq.2026-12-23" },
      body: { status: "pending", amount_paid: 2000, paid_on: null },
    });
    expect(screen.getByText("Undone. ₹10,000 from Asha is unpaid again.")).toBeTruthy();
    expect(shownDates()).toEqual(["Due 15 Dec 2026"]);
  });

  it("does not overwrite a payment that was already marked as paid elsewhere", async () => {
    tables.payments = [payment("a", "2026-12-15")];
    await openList();
    Object.assign(tables.payments[0], { status: "paid", amount_paid: 12000, paid_on: "2026-12-20" });
    await press("Mark paid");

    expect(screen.getByText("This payment was already marked as paid.")).toBeTruthy();
    expect(screen.queryByText("Undo")).toBeNull();
    expect(tables.payments[0].paid_on).toBe("2026-12-20");
    expect(shownDates()).toEqual([]);
  });

  it.each([
    ["another amount", { amount_due: 15000 }, "Amount due: ₹15,000"],
    ["another due date", { due_date: "2027-01-10" }, "Due date: 10 Jan 2027"],
    ["a part that was received", { amount_paid: 700 }, "Amount received: ₹700"],
  ])("does not close a payment that has %s by now", async (_name, change, words) => {
    tables.payments = [payment("a", "2026-12-15")];
    await openList();
    Object.assign(tables.payments[0], change);
    await press("Mark paid");
    expect(screen.getByText(`This payment was changed in the meantime. Nothing was saved. It says now: ${words}.`)).toBeTruthy();
    expect(tables.payments[0]).toMatchObject({ status: "pending", ...change });
  });

  it("does not call a deleted payment paid", async () => {
    tables.payments = [payment("a", "2026-12-15")];
    await openList();
    tables.payments = [];
    await press("Mark paid");
    expect(screen.getByText(/^This payment was deleted in the meantime\./)).toBeTruthy();
  });

  it("does not undo a change that was made in the meantime", async () => {
    tables.payments = [payment("a", "2026-12-15")];
    await openList();
    await press("Mark paid");
    Object.assign(tables.payments[0], { amount_paid: 8500, paid_on: "2026-12-20" });
    await press("Undo");

    expect(screen.getByText("Not undone, because this payment was changed in the meantime.")).toBeTruthy();
    expect(tables.payments[0]).toMatchObject({ status: "paid", amount_paid: 8500, paid_on: "2026-12-20" });
  });

  it("admits when it is not certain whether marking or undoing was saved", async () => {
    tables.payments = [payment("a", "2026-12-15"), payment("b", "2026-12-16", { amount_due: 500 })];
    await openList();
    loseAnswers("PATCH payments");
    await press(/^Mark paid/);
    expect(screen.getByText(/^Not sure whether ₹500 from Asha was marked as paid\. Could not reach the server\./)).toBeTruthy();
    expect(screen.queryByText("Undo")).toBeNull();
    // The list was read again and shows how it really is.
    expect(shownDates()).toEqual(["Due 15 Dec 2026"]);

    repair();
    await press("Mark paid");
    loseAnswers("PATCH payments");
    await press("Undo");
    expect(screen.getByText(/^Not sure whether ₹12,000 from Asha is unpaid again\./)).toBeTruthy();
    expect(shownDates()).toEqual(["Due 15 Dec 2026"]);

    // It is unpaid already, and nobody else has touched it.
    repair();
    await press("Undo");
    expect(screen.getByText("Undone. ₹12,000 from Asha is unpaid again.")).toBeTruthy();
  });

  it("says so when marking or undoing fails, and offers Undo again", async () => {
    tables.payments = [payment("a", "2026-12-15")];
    await openList();
    breakDown("PATCH payments");
    await press("Mark paid");
    expect(screen.getByText("Could not mark ₹12,000 from Asha as paid. The database is being repaired.")).toBeTruthy();
    expect(shownDates()).toEqual(["Due 15 Dec 2026"]);

    repair();
    await press("Mark paid");
    breakDown("PATCH payments");
    await press("Undo");
    expect(screen.getByText("Could not undo. ₹12,000 from Asha is still marked as paid. The database is being repaired.")).toBeTruthy();

    repair();
    await press("Undo");
    expect(tables.payments[0].status).toBe("pending");
  });

  it("offers no Mark paid for a payment without an amount", async () => {
    tables.payments = [payment("a", "2026-12-15", { amount_due: null })];
    await openList();
    expect(shownDates()).toEqual(["Due 15 Dec 2026"]);
    expect(screen.queryByText("Mark paid")).toBeNull();
  });

  const list = () => screen.UNSAFE_getAllByType(FlatList).at(-1)!;
  const ids = () => list().props.data.map(({ id }: { id: string }) => id);
  const number = (i: number) => String(i).padStart(3, "0");

  async function scrollToEnd() {
    fireEvent(list(), "endReached");
    await pass(1);
  }

  it("loads more at the end of the list", async () => {
    tables.payments = Array.from({ length: 130 }, (_, i) => payment(number(i), "2026-12-15"));
    await openList();
    const seen = [ids().length];

    for (let i = 0; i < 3; i++) {
      await scrollToEnd();
      seen.push(ids().length);
    }
    expect(seen).toEqual([50, 100, 130, 130]);
    expect(new Set(ids()).size).toBe(130);
  });

  it("asks only for the rows that are missing, and leaves the others as they are", async () => {
    tables.payments = Array.from({ length: 130 }, (_, i) => payment(number(i), "2026-12-15"));
    await openList();
    const before = list().props.data;
    const requests = sentWith("GET").length;
    // Paid in the web app in the meantime. The rows after it move up, and none of them may be skipped.
    Object.assign(tables.payments[3], { status: "paid", paid_on: "2026-12-20" });
    await scrollToEnd();

    expect(sentWith("GET")).toHaveLength(requests + 1);
    expect(ids()).toEqual(Array.from({ length: 100 }, (_, i) => number(i)));
    expect(list().props.data.slice(0, 50).every((row: unknown, i: number) => row === before[i])).toBe(true);
  });

  it("goes on after payments of different days, and ends with those without a date", async () => {
    tables.payments = Array.from({ length: 120 }, (_, i) =>
      payment(number(i), i < 70 ? `2027-01-${String(1 + Math.floor(i / 7)).padStart(2, "0")}` : null),
    );
    await openList();
    await scrollToEnd();
    await scrollToEnd();
    expect(ids()).toEqual(Array.from({ length: 120 }, (_, i) => number(i)));

    tables.payments = Array.from({ length: 70 }, (_, i) =>
      ({ ...paid(number(i), `2026-12-${i < 60 ? 20 : 10}`), ...(i > 65 && { paid_on: null }) }),
    );
    await press("Paid");
    await scrollToEnd();
    expect(ids()).toEqual(Array.from({ length: 70 }, (_, i) => number(i)));
  });

  it("keeps the rows when loading more fails, says why and tries again", async () => {
    tables.payments = Array.from({ length: 60 }, (_, i) => payment(number(i), "2026-12-15"));
    await openList();
    breakDown("GET payments");
    await scrollToEnd();
    expect(ids()).toHaveLength(50);
    // The end of a long list is not drawn in a test, so this looks at what the list was given.
    act(() => list().props.ListFooterComponent.props.children.props.onRetry());
    repair();
    await pass(1);
    expect(ids()).toHaveLength(60);
  });

  it("still has all rows after one of them is marked as paid", async () => {
    tables.payments = Array.from({ length: 130 }, (_, i) => payment(number(i), "2026-12-15"));
    await openList();
    await scrollToEnd();
    fireEvent.press(screen.getAllByText("Mark paid")[0]);
    await pass(1);
    expect(ids()).toEqual(Array.from({ length: 100 }, (_, i) => number(i + 1)));
  });

  it("opens the policy of a payment", async () => {
    tables.payments = [payment("a", "2026-12-15")];
    tables.policies = [{ id: "p1", ...policies, payments: [] }];
    await openList();
    await press(/^Asha/);
    expect(screen.getByText("Policy POL-1")).toBeTruthy();
  });

  it("shows why it could not load instead of an empty list", async () => {
    breakDown("GET payments");
    await openList();
    expect(screen.queryByText("No payments are waiting to be paid")).toBeNull();
    // The dashboard, in its own tab, shows the same reason.
    expect(screen.getAllByText("The database is being repaired.").length).toBeGreaterThan(0);

    repair();
    await press("Try again");
    expect(screen.getByText("No payments are waiting to be paid")).toBeTruthy();
  });
});
