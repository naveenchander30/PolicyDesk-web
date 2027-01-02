import { fireEvent, screen } from "@testing-library/react-native";
import {
  breakDown, loseAnswers, openApp, pass, pickDay, press, repair, sentWith, tables, type, useTestApp,
} from "../test-app";
import { AMOUNT_HELP } from "@policydesk/shared/money";

const policy = (id: string, client: string, number: string | null) => ({
  id,
  policy_number: number,
  premium_amount: 12000,
  signed_on: "2025-12-15",
  status: "active",
  insurance_types: { name: "Motor" },
  clients: { name: client },
});

async function openForm() {
  await openApp();
  await press("Add");
  await press("Record payment");
}

const save = () => press("Create payment");

const ID = expect.stringMatching(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);

async function turnOnAlreadyPaid() {
  fireEvent(screen.getByLabelText("Already paid"), "valueChange", true);
  await pass(1);
}

describe("payment form", () => {
  useTestApp();

  beforeEach(() => {
    tables.clients = [{ id: "c1", name: "Asha" }, { id: "c2", name: "Ravi" }];
    tables.policies = [policy("p1", "Asha", "POL-1"), policy("p2", "Asha", "POL-2"), policy("p3", "Ravi", null)];
  });

  it("chooses an existing payment by customer ID and adds money without creating a second entry", async () => {
    tables.payments = [{
      id: "y1", policy_id: "p1", due_date: "2027-01-01", amount_due: 500, amount_paid: 50, paid_on: null,
      status: "pending", policies: { ...policy("p1", "Asha", "POL-1"), clients: { name: "Asha", customer_id: "A001" } },
    }];
    await openForm();
    await press(/^Payment: /);
    type("Search", "A001");
    await press("Asha · A001");
    expect(screen.getByText("₹450 left to pay")).toBeTruthy();
    await press("Part payment");
    type("Received now (₹)", "450");
    await press("Save part payment");
    expect(screen.getByText(/Enter less than ₹450/)).toBeTruthy();
    type("Received now (₹)", "100.25");
    await press("Save part payment");
    expect(tables.payments).toMatchObject([{ status: "pending", amount_paid: 150.25 }]);
    await press("Add");
    await press("Record payment");
    await press(/^Payment: /);
    await press("Asha · A001");
    expect(screen.getByText("₹349.75 left to pay")).toBeTruthy();
    await press("Save full payment");
    expect(tables.payments).toMatchObject([{ status: "paid", amount_paid: 500, paid_on: "2026-12-23" }]);
    expect(sentWith("POST")).toEqual([]);
  });

  it("asks for what is missing and saves nothing until then", async () => {
    await openForm();
    await save();
    expect(screen.getByText("Choose a policy.")).toBeTruthy();

    await press(/^Policy: /);
    await press("Asha - Motor POL-2");
    await save();
    expect(screen.getAllByText(AMOUNT_HELP).length).toBeGreaterThan(0);

    type("Amount due (₹)", "15,000");
    await save();
    expect(screen.getByText("Enter the day it is due.")).toBeTruthy();
    expect(sentWith("POST")).toEqual([]);
  });

  it("saves 15,000 as 15000, unpaid and without a payment date, and goes back", async () => {
    await openForm();
    await press(/^Policy: /);
    await press("Asha - Motor POL-2");
    type("Amount due (₹)", "15,000");
    expect(screen.getByText("₹15,000")).toBeTruthy();
    await pickDay("Due date", "2027-01-15");
    await save();

    expect(sentWith("POST")).toEqual([
      expect.objectContaining({
        table: "payments",
        body: { id: ID, policy_id: "p2", amount_due: 15000, due_date: "2027-01-15", status: "pending" },
      }),
    ]);
    expect(screen.queryByText("Create payment")).toBeNull();
    expect(screen.getByText("Active policies")).toBeTruthy();
  });

  it.each(["-75", "0", "15.000,00", "1500 or so"])("saves nothing for %p", async (amount) => {
    await openForm();
    await press(/^Policy: /);
    await press("Asha - Motor POL-1");
    await pickDay("Due date", "2027-01-15");
    type("Amount due (₹)", amount);
    await save();
    expect(screen.getAllByText(AMOUNT_HELP).length).toBeGreaterThan(0);
    expect(sentWith("POST")).toEqual([]);
  });

  it("saves status, amount and date together for a payment that is already paid", async () => {
    await openForm();
    await press(/^Policy: /);
    await press("Ravi - Motor (no number)");
    type("Amount due (₹)", "1,50,000.50");
    await pickDay("Due date", "2026-12-15");
    expect(screen.queryByText("Paid on")).toBeNull();
    await turnOnAlreadyPaid();
    expect(screen.getByLabelText("Paid on: 23 Dec 2026")).toBeTruthy();
    await pickDay("Paid on", "2026-12-12");
    await save();

    expect(sentWith("POST")[0].body).toEqual({
      id: ID,
      policy_id: "p3",
      amount_due: 150000.5,
      due_date: "2026-12-15",
      status: "paid",
      amount_paid: 150000.5,
      paid_on: "2026-12-12",
    });
  });

  it("refuses a day of payment that has not come yet", async () => {
    await openForm();
    await press(/^Policy: /);
    await press("Asha - Motor POL-1");
    type("Amount due (₹)", "1000");
    await pickDay("Due date", "2026-12-20");
    await turnOnAlreadyPaid();
    await pickDay("Paid on", "2027-12-20");
    await save();
    expect(screen.getByText("The day it was paid cannot be after today.")).toBeTruthy();
    expect(sentWith("POST")).toEqual([]);
  });

  it("keeps what was entered when saving fails", async () => {
    await openForm();
    await press(/^Policy: /);
    await press("Asha - Motor POL-1");
    type("Amount due (₹)", "500");
    await pickDay("Due date", "2027-01-15");
    breakDown("POST payments");
    await save();
    expect(screen.getByText("The database is being repaired.")).toBeTruthy();
    expect(screen.getByLabelText("Amount due (₹)").props.value).toBe("500");
  });

  describe("when the answer to a saved payment is lost", () => {
    beforeEach(async () => {
      await openForm();
      await press(/^Policy: /);
      await press("Asha - Motor POL-1");
      type("Amount due (₹)", "500");
      await pickDay("Due date", "2027-01-15");
      loseAnswers("POST payments");
      await save();
      expect(screen.getByText("Could not reach the server. Check your connection and try again.")).toBeTruthy();
      repair();
    });

    it("saves it once when the button is pressed again", async () => {
      await save();
      expect(sentWith("POST")).toHaveLength(2);
      expect(tables.payments).toHaveLength(1);
      expect(screen.queryByText("Create payment")).toBeNull();
    });

    it("does not claim that later changes in the form were saved", async () => {
      type("Amount due (₹)", "5000");
      await save();
      expect(screen.getByText(/^This was already saved when you pressed the button before, with other details\./)).toBeTruthy();
      expect(tables.payments).toMatchObject([{ amount_due: 500 }]);
    });
  });

  it("gives every new form its own payment", async () => {
    await openApp();
    for (let i = 0; i < 2; i++) {
      await press("Add");
      await press("Record payment");
      if (i > 0) await press("Add an extra payment");
      await press(/^Policy: /);
      await press("Asha - Motor POL-1");
      type("Amount due (₹)", "500");
      await pickDay("Due date", "2027-01-15");
      await save();
    }
    expect(tables.payments).toHaveLength(2);
  });

  it("says so when the policies cannot be loaded", async () => {
    await openApp();
    breakDown("GET policies");
    await press("Add");
    await press("Record payment");
    expect(screen.getByText("The database is being repaired.")).toBeTruthy();
    expect(screen.queryByText("There are no policies yet. Add the policy first.")).toBeNull();
    expect(screen.queryByText("Create payment")).toBeNull();

    repair();
    await press("Try again");
    expect(screen.getByText("Create payment")).toBeTruthy();
  });
});
