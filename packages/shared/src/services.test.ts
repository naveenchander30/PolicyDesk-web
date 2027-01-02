import { describe, expect, it } from "vitest";
import { changeStart, isOneOff, matchesService, paymentPlan, serviceChoices } from "./services";
import { amountOwed } from "./payment-status";
import { paidFacts, partPayment } from "./payment-changes";

const initial = { starts_on: "", expires_on: "", frequency: "yearly", due_date: "", last_premium_on: "" };

describe("manual service entry", () => {
  it("follows the start date, including leap day, until the agent chooses an expiry", () => {
    const leap = changeStart(initial, "2028-02-29");
    expect(leap.expires_on).toBe("2029-02-28");
    expect(changeStart(leap, "2028-04-01").expires_on).toBe("2029-04-01");
    expect(changeStart({ ...leap, expires_on: "2029-03-31" }, "2028-04-01").expires_on).toBe("2029-03-31");
  });

  it.each([
    ["yearly", "2028-01-31"], ["monthly", "2027-02-28"], ["quarterly", "2027-04-30"],
    ["half_yearly", "2027-07-31"], ["single", "2028-01-31"]
  ])("anchors %s to the last day of the term", (frequency, expected) => {
    const facts = { ...initial, ...changeStart(initial, "2027-01-31"), frequency };
    expect(paymentPlan(facts, "expiry", true, null, "2027-01-01").due_date).toBe(expected);
  });

  it("does not add a second annual charge for a few days of extension", () => {
    const facts = { ...initial, starts_on: "2027-01-01", expires_on: "2028-01-03" };
    expect(paymentPlan(facts, "expiry", true, null, "2027-01-01").due_date).toBe("2028-01-03");
    expect(paymentPlan({ ...facts, expires_on: "2030-01-01" }, "expiry", true, null, "2027-01-01").due_date).toBe("2028-01-01");
    expect(paymentPlan({ ...facts, due_date: "2027-04-01" }, null, true).due_date).toBe("2027-04-01");
  });

  it.each([
    ["yearly", "2027-12-31"], ["half_yearly", "2027-06-30"], ["quarterly", "2027-03-31"], ["monthly", "2027-01-31"]
  ])("counts every year of a %s term that ends the day before its anniversary", (frequency, expected) => {
    const facts = { ...initial, starts_on: "2027-01-01", expires_on: "2028-12-31", frequency };
    expect(paymentPlan(facts, "expiry", true, null, "2027-01-01").due_date).toBe(expected);
  });

  it.each([
    ["yearly", "2027-03-31"], ["monthly", "2027-01-31"], ["half_yearly", "2027-03-31"], ["single", "2035-03-31"]
  ])("does not ask for the past years of an old %s policy", (frequency, expected) => {
    const facts = { ...initial, starts_on: "2015-03-31", expires_on: "2035-03-31", frequency };
    expect(paymentPlan(facts, "expiry", true, null, "2027-01-02").due_date).toBe(expected);
  });

  it("keeps the saved schedule until a date or the frequency changes, and the last payment of a term that is over", () => {
    const facts = { ...initial, starts_on: "2015-03-31", expires_on: "2035-03-31" };
    const saved = { ...facts, billing_mode: "expiry" as const, auto_instalments: true, due_date: "2024-03-31" };
    expect(paymentPlan(facts, "expiry", true, saved, "2027-01-02").due_date).toBe("2024-03-31");
    expect(paymentPlan({ ...facts, frequency: "monthly" }, "expiry", true, saved, "2027-01-02").due_date).toBe("2027-01-31");
    expect(paymentPlan({ ...facts, expires_on: "2026-03-31" }, "expiry", true, saved, "2027-01-02").due_date).toBe("2026-03-31");
  });

  it("treats every type of the one-time kind as a service", () => {
    const types = [{ id: "a", name: "Flight ticket", category: "service" }, { id: "b", name: "Home", category: "other" }];
    expect([isOneOff(types, "a"), isOneOff(types, "b"), isOneOff(types, "Visa")]).toEqual([true, false, true]);
  });

  it("uses the saved service type and creates just one amount on the service date", () => {
    const types = [{ id: "v", name: "VISA" }];
    expect(serviceChoices(types)).toHaveLength(4);
    expect(isOneOff(types, "v")).toBe(true);
    expect(paymentPlan({ ...initial, ...changeStart(initial, "2027-08-15") }, "once", true)).toMatchObject({
      frequency: "single", due_date: "2027-08-15", expires_on: null, auto_instalments: true
    });
  });

  it("matches references and company names without separators, and keeps names distinct", () => {
    const policy = { clients: { name: "Meera Shah", customer_id: "TN-007" }, insurers: { name: "Sun Cover" },
      insurance_types: { name: "Motor" } };
    for (const text of ["tn007", "SUNcover", "motor", "shah"]) expect(matchesService(policy, text)).toBe(true);
    expect(matchesService(policy, "Asha")).toBe(false);
  });
});

it("adds each receipt in paise and takes only the remainder on full payment", () => {
  const start = { status: "pending", amount_due: 100, amount_paid: 0 };
  const after = partPayment(partPayment(start, "99.97"), "0.01");
  expect(after).toMatchObject({ status: "pending", amount_paid: 99.98, paid_on: null });
  expect(amountOwed(after)).toBe(0.02);
  for (const value of ["0", "-1", "0.02", "1"]) expect(() => partPayment(after, value)).toThrow();
  const paid = paidFacts(after, "2027-01-01");
  expect(paid).toMatchObject({ status: "paid", amount_paid: 100, paid_on: "2027-01-01" });
  expect(amountOwed(paid)).toBe(0);
  expect(() => partPayment(paid, "0.01")).toThrow();
});
