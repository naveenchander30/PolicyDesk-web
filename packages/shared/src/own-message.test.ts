import { expect, it } from "vitest";
import { ownMessageText, ownWhatsAppLink, paymentsToMention, toRemindNow } from "./own-message";

const motor = { policy_number: "POL-1", insurance_types: { name: "Motor" } };
const row = (id: string, facts = {}) => ({ id, status: "pending", due_date: "2026-12-10", amount_due: 12000, amount_paid: 0, ...facts });

it("mentions what is still owed, oldest first", () => {
  const payments = paymentsToMention(motor, [
    row("later", { due_date: "2027-01-10" }),
    row("paid", { status: "paid" }),
    row("no-date", { due_date: null }),
    row("part", { amount_paid: 2000 })
  ]);
  expect(payments.map(({ id }) => id)).toEqual(["part", "later", "no-date"]);
  expect(ownMessageText(" Asha\nRao ", payments)).toBe(
    "Hello Asha Rao, this is a reminder about your payment. Motor policy POL-1: ₹10,000 due 10 Dec 2026; " +
      "Motor policy POL-1: ₹12,000 due 10 Jan 2027; Motor policy POL-1: ₹12,000. If you have already paid, please tell me."
  );
});

it("names what is due by a day, or else only what comes next", () => {
  const [late, soon, later] = ["2026-12-10", "2027-01-02", "2027-02-02"].map((due_date) => row(due_date, { due_date }));
  const ids = (...rows: ReturnType<typeof row>[]) => toRemindNow(paymentsToMention(motor, rows), "2027-01-04").map(({ id }) => id);
  expect(ids(later, soon, late)).toEqual(["2026-12-10", "2027-01-02"]);
  expect(ids(later, row("after", { due_date: "2027-03-02" }))).toEqual(["2027-02-02"]);
  expect(ids()).toEqual([]);
});

it("only greets a client who owes nothing", () => {
  expect(ownMessageText("Asha", [])).toBe("Hello Asha, ");
});

it("makes a link that survives every character", () => {
  const text = "₹12,000 & more? #1\n100% नमस्ते";
  const link = new URL(ownWhatsAppLink("+91 98765-43210", text));
  expect(link.origin + link.pathname).toBe("https://wa.me/919876543210");
  expect(link.searchParams.get("text")).toBe(text);
});
