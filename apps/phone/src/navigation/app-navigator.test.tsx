import { screen } from "@testing-library/react-native";
import { answerAfter, goBack, openApp, openTab, pass, pickDay, press, sentWith, tables, type, useTestApp } from "@/features/test-app";

describe("moving between screens", () => {
  useTestApp();

  beforeEach(() => {
    const policy = {
      id: "p1",
      client_id: "c1",
      insurance_type_id: "t1",
      policy_number: "POL-1",
      premium_amount: 12000,
      signed_on: null,
      expires_on: null,
      status: "active",
      insurance_types: { name: "Motor" },
      clients: { name: "Asha" },
      payments: [],
    };
    tables.clients = [{ id: "c1", name: "Asha", phone: "98765 43210", email: null, notes: null, policies: [policy] }];
    tables.policies = [policy];
    tables.insurance_types = [{ id: "t1", name: "Motor" }];
  });

  it("goes from a client to a policy to a new payment, and back the same way", async () => {
    await openApp();
    await openTab("Clients");
    await press("Asha");
    expect(screen.getByText("Phone: 98765 43210")).toBeTruthy();

    await press("Motor POL-1");
    expect(screen.getByText("Policy POL-1")).toBeTruthy();

    await press("Add payment");
    expect(screen.getByLabelText("Policy: Asha - Motor POL-1")).toBeTruthy();
    type("Amount due (₹)", "12000");
    await pickDay("Due date", "2027-01-15");
    await press("Create payment");
    expect(sentWith("POST")[0].body).toMatchObject({ policy_id: "p1", amount_due: 12000 });

    // Saving returned to the policy.
    expect(screen.queryByText("Create payment")).toBeNull();
    expect(screen.getByText("Policy POL-1")).toBeTruthy();

    await goBack();
    expect(screen.queryByText("Policy POL-1")).toBeNull();
    expect(screen.getByText("Phone: 98765 43210")).toBeTruthy();

    await goBack();
    expect(screen.queryByText("Phone: 98765 43210")).toBeNull();
    expect(screen.getByLabelText("Search clients")).toBeTruthy();
  });

  it("closes a form when it is saved, though the answer takes long", async () => {
    await openApp();
    await openTab("Clients");
    await press("Asha");
    await press("Motor POL-1");
    await press("Add payment");
    type("Amount due (₹)", "12000");
    await pickDay("Due date", "2027-01-15");
    answerAfter(5);
    await press("Create payment");
    await pass(10);
    expect(sentWith("POST")).toHaveLength(1);
    expect(screen.queryByText("Create payment")).toBeNull();
    expect(screen.getByText("Policy POL-1")).toBeTruthy();
  });

  it("goes back only once when a form is closed while it saves", async () => {
    await openApp();
    await openTab("Clients");
    await press("Asha");
    await press("Motor POL-1");
    await press("Add payment");
    type("Amount due (₹)", "12000");
    await pickDay("Due date", "2027-01-15");
    answerAfter(5);
    await press("Create payment");
    await goBack();
    await pass(10);
    expect(sentWith("POST")).toHaveLength(1);
    expect(screen.getByText("Policy POL-1")).toBeTruthy();
  });

  it("adds a policy for the client whose page is open", async () => {
    await openApp();
    await openTab("Clients");
    await press("Asha");
    await press("Add policy");
    expect(screen.getByLabelText("Client: Asha")).toBeTruthy();
  });

  it("opens the right screen from what can be added on Today", async () => {
    await openApp();
    await press("Add");
    await press("Add client");
    expect(screen.getByLabelText("Phone")).toBeTruthy();
    await goBack();

    await press("Add");
    await press("Record payment");
    expect(screen.getByText("Create payment")).toBeTruthy();
    await goBack();

    await press("View policies");
    expect(screen.getByText("Motor POL-1 · ₹12,000")).toBeTruthy();
  });
});
