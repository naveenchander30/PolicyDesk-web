import { describe, expect, it } from "vitest";
import { dueListTexts, dueMessage, dueRange, type DueRow, groupDue } from "./due-list";

const row = (facts: Partial<DueRow> = {}): DueRow => ({
  payment_id: "a", due_date: "2026-12-30", owed: 1200, policy_id: "p", policy_number: "M-1", vehicle_number: null, insurance_type: "Motor",
  client_id: "asha", client_name: "Asha\nRao", client_phone: "98765 43210", family_id: null, family_name: null, contact_id: null, contact_name: null, contact_phone: null, ...facts
});
const range = { from: "2026-12-28", until: "2027-01-03" };
const options = { today: "2026-12-28" };

describe("dueRange", () => {
  it.each([["2026-12-28"], ["2026-12-31"], ["2027-01-03"]])("takes the week of %s from Monday to Sunday", (day) => {
    expect(dueRange("week", day)).toEqual(range);
  });
  it("takes whole months", () => {
    expect(dueRange("month", "2028-02-10")).toEqual({ from: "2028-02-01", until: "2028-02-29" });
    expect(dueRange("month", "2026-12-31")).toEqual({ from: "2026-12-01", until: "2026-12-31" });
  });
});

describe("dueListTexts", () => {
  it("lists payments with their total, and marks what is overdue", () => {
    expect(dueListTexts([row({ due_date: "2026-12-20", owed: 0.1 }), row({ vehicle_number: "KA 01", owed: 0.2 })], range, { ...options, withOverdue: true })).toEqual([
      [
        "Payments due until 3 Jan 2027, with everything overdue", "", "Together ₹0.30 in 2 payments",
        "20 Dec 2026: Asha Rao, Motor M-1, ₹0.10, 98765 43210 (overdue)", "30 Dec 2026: Asha Rao, Motor M-1 KA 01, ₹0.20, 98765 43210"
      ].join("\n")
    ]);
  });
  it("says so when nothing is due", () => {
    expect(dueListTexts([], range, options)).toEqual(["No payment is due from 28 Dec 2026 to 3 Jan 2027."]);
  });
  it("splits a long list between lines and loses none", () => {
    const parts = dueListTexts(Array.from({ length: 100 }, (_, i) => row({ policy_number: `N${i}` })), range, { ...options, longest: 500 });
    expect(parts[0]).toContain(`Part 1 of ${parts.length}`);
    expect(Math.max(...parts.map((part) => part.length))).toBeLessThan(620);
    expect(parts.join("\n").match(/^30 Dec 2026: .* 98765 43210$/gm)).toHaveLength(100);
  });
});

describe("telling clients", () => {
  const family = { family_id: "f", family_name: "Rao", contact_id: "meena", contact_name: "Meena", contact_phone: "1" };

  it("writes to each client once, and to the contact for a family", () => {
    const groups = groupDue([row({ ...family }), row({ client_id: "ravi", client_name: "Ravi" }), row({ ...family, client_id: "bela", client_name: "Bela", owed: 0.5 })]);
    expect(groups.map(({ id, clientId, name, phone, familyName, total }) => [id, clientId, name, phone, familyName, total])).toEqual([
      ["f", "meena", "Meena", "1", "Rao", 1200.5], ["ravi", "ravi", "Ravi", "98765 43210", null, 1200]
    ]);
    expect(dueMessage(groups[0])).toBe(
      "Hello Meena, these payments are due:\n- Asha Rao, Motor M-1: ₹1,200, due 30 Dec 2026\n- Bela, Motor M-1: ₹0.50, due 30 Dec 2026\nIf you have already paid, please tell me."
    );
    expect(dueMessage(groups[1])).toBe(
      "Hello Ravi, this payment is due:\n- Motor M-1: ₹1,200, due 30 Dec 2026\nIf you have already paid, please tell me."
    );
  });
  it("writes to the clients themselves while a family has no contact", () => {
    const none = { family_id: "f", family_name: "Rao" };
    expect(groupDue([row(none), row({ ...none, client_id: "bela" })]).map(({ id }) => id)).toEqual(["asha", "bela"]);
  });
});
