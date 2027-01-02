import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "@/components/toast-context";
import { fakeDataApi, uuid } from "@/test/fake-data-api";
import { MarkPaidButton } from "./mark-paid-button";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

const unpaid = {
  id: uuid(1),
  policy_id: uuid(10),
  amount_due: 12000,
  amount_paid: 500,
  paid_on: null,
  due_date: "2026-12-10",
  status: "pending",
  created_at: "2026-11-01T00:00:00Z"
};

function show(payment: typeof unpaid | { amount_due: null } = unpaid) {
  render(
    <ToastProvider>
      <MarkPaidButton payment={{ ...unpaid, ...payment }} clientName="Asha" />
    </ToastProvider>
  );
}

const markPaid = () => userEvent.click(screen.getByRole("button", { name: "Mark paid" }));

describe("MarkPaidButton", () => {
  beforeEach(() => {
    refresh.mockReset();
    vi.useFakeTimers({ now: new Date("2026-12-31T19:00:00Z"), toFake: ["Date"] });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("records status, amount and the day in India together, and Undo puts everything back", async () => {
    const api = fakeDataApi({ payments: [{ ...unpaid }, { ...unpaid, id: uuid(2) }] });
    show();
    await markPaid();

    expect(screen.getByRole("status")).toHaveTextContent("Marked ₹11,500 from Asha as paid.");
    expect(api.tables.payments).toEqual([
      { ...unpaid, status: "paid", amount_paid: 12000, paid_on: "2027-01-01" },
      { ...unpaid, id: uuid(2) }
    ]);
    expect(refresh).toHaveBeenCalledTimes(1);

    await userEvent.click(screen.getByRole("button", { name: "Undo" }));

    expect(screen.getByRole("status")).toHaveTextContent("Undone. ₹11,500 from Asha is unpaid again.");
    expect(api.tables.payments[0]).toEqual(unpaid);
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it("does not overwrite a payment that was marked as paid somewhere else", async () => {
    const paidOnThePhone = { ...unpaid, status: "paid", amount_paid: 11000, paid_on: "2026-12-20" };
    const api = fakeDataApi({ payments: [{ ...paidOnThePhone }] });
    show();
    await markPaid();

    expect(screen.getByRole("status")).toHaveTextContent("This payment was already marked as paid.");
    expect(screen.queryByRole("button", { name: "Undo" })).not.toBeInTheDocument();
    expect(api.tables.payments).toEqual([paidOnThePhone]);
    expect(refresh).toHaveBeenCalled();
  });

  it.each([
    ["the amount", { amount_due: 15000 }, "Amount due: ₹15,000"],
    ["the due date", { due_date: "2027-01-10" }, "Due date: 10 Jan 2027"],
    ["what was received", { amount_paid: 700 }, "Amount received: ₹700"]
  ])("does not close a payment when %s was changed since the page was opened", async (_name, change, words) => {
    const api = fakeDataApi({ payments: [{ ...unpaid, ...change }] });
    show();
    await markPaid();
    expect(screen.getByRole("status")).toHaveTextContent(`This payment was changed in the meantime. Nothing was saved. It says now: ${words}.`);
    expect(api.tables.payments).toEqual([{ ...unpaid, ...change }]);
    expect(refresh).toHaveBeenCalled();
  });

  it("does not call a deleted payment paid", async () => {
    fakeDataApi({ payments: [] });
    show();
    await markPaid();
    expect(screen.getByRole("status")).toHaveTextContent("This payment was deleted in the meantime.");
    expect(screen.queryByText(/marked as paid/)).not.toBeInTheDocument();
  });

  it("counts as undone when only the answer to an earlier Undo was lost", async () => {
    const api = fakeDataApi({ payments: [{ ...unpaid }] });
    show();
    await markPaid();
    api.losesAnswers = true;
    await userEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Not sure whether ₹11,500 from Asha is unpaid again.");
    api.losesAnswers = false;
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Undone. ₹11,500 from Asha is unpaid again.")).toBeInTheDocument();
    expect(api.tables.payments).toEqual([unpaid]);
  });

  it("says why it failed and can be pressed again", async () => {
    const api = fakeDataApi({ payments: [{ ...unpaid }] });
    api.failure = { status: 503, body: "<html>Service unavailable</html>" };
    show();
    await markPaid();

    expect(screen.getByRole("alert")).toHaveTextContent(
      "Not sure whether ₹11,500 from Asha was marked as paid. The server is not responding."
    );
    expect(refresh).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Mark paid" })).toBeEnabled();
  });

  it("says so when the database refused", async () => {
    const api = fakeDataApi({ payments: [{ ...unpaid }] });
    api.failure = { status: 400, body: JSON.stringify({ code: "23514", message: "violates check constraint" }) };
    show();
    await markPaid();

    expect(screen.getByRole("alert")).toHaveTextContent("Could not mark ₹11,500 from Asha as paid.");
  });

  it("does not undo a change that somebody made in the meantime", async () => {
    const api = fakeDataApi({ payments: [{ ...unpaid }] });
    show();
    await markPaid();
    const corrected = { ...unpaid, status: "paid", amount_paid: 777, paid_on: "2026-12-20" };
    api.tables.payments[0] = { ...corrected };
    await userEvent.click(screen.getByRole("button", { name: "Undo" }));

    expect(screen.getByRole("status")).toHaveTextContent("Not undone, because this payment was changed in the meantime.");
    expect(api.tables.payments).toEqual([corrected]);
  });

  it("offers Undo again when undoing failed", async () => {
    const api = fakeDataApi({ payments: [{ ...unpaid }] });
    show();
    await markPaid();
    api.failure = { status: 503, body: "<html>Service unavailable</html>" };
    await userEvent.click(screen.getByRole("button", { name: "Undo" }));

    expect(screen.getByRole("alert")).toHaveTextContent("Not sure whether ₹11,500 from Asha is unpaid again.");

    api.failure = null;
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(api.tables.payments[0]).toEqual(unpaid));
  });

  it("cannot be pressed twice while it is saving", async () => {
    const api = fakeDataApi({ payments: [{ ...unpaid }] });
    show();
    const button = screen.getByRole("button", { name: "Mark paid" });
    fireEvent.click(button);
    fireEvent.click(button);

    expect(button).toBeDisabled();
    expect(button).toHaveTextContent("Saving...");
    await screen.findByText(/^Marked/);
    expect(api.requests).toHaveLength(1);
  });

  it("is not offered for a payment without an amount", () => {
    show({ amount_due: null });
    expect(screen.queryByRole("button", { name: "Mark paid" })).not.toBeInTheDocument();
  });
});
