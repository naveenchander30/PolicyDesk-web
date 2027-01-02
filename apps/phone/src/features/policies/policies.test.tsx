import { screen } from "@testing-library/react-native";
import { FlatList } from "react-native";
import {
  functions, pickDay, answer, answerAfter, breakDown, goBack, loseAnswers, openApp, openTab, pass, press, repair, sentWith, tables, type, useTestApp,
} from "../test-app";
import { AMOUNT_HELP } from "@policydesk/shared/money";

const policy = (other = {}) => ({
  id: "p1",
  client_id: "c1",
  insurance_type_id: "t1",
  policy_number: "POL-1",
  premium_amount: 12000,
  signed_on: "2025-12-15",
  expires_on: "2026-12-14",
  auto_instalments: false,
  status: "inactive",
  created_at: "2025-12-15T00:00:00Z",
  insurance_types: { name: "Motor" },
  clients: { name: "Asha" },
  payments: [],
  ...other,
});

async function openPolicies() {
  await openApp();
  await openTab("Policies");
}

async function openPolicy() {
  await openPolicies();
  await press("Asha");
}

describe("policies", () => {
  useTestApp();

  beforeEach(() => {
    tables.clients = [{ id: "c1", name: "Asha", phone: "98765 43210", created_at: "2025-12-01" }];
    tables.insurance_types = [{ id: "t1", name: "Motor" }, { id: "t2", name: "Health" }];
  });

  it("defaults to yearly and keeps a custom expiry while changing the start date", async () => {
    await openPolicies();
    await press("Add policy");
    await press(/^Client: /);
    await press("Asha");
    await press(/^Service type: /);
    await press("Health");
    await pickDay("Starts on", "2028-02-29");
    expect(screen.getByLabelText("Expires on: 28 Feb 2029")).toBeTruthy();
    if (screen.queryByText("Done")) await press("Done");
    await pickDay("Expires on", "2029-04-30");
    if (screen.queryByText("Done")) await press("Done");
    await pickDay("Starts on", "2028-03-01");
    type("Premium (₹)", "500");
    await press("Create policy");
    expect(sentWith("POST")[0].body).toMatchObject({
      frequency: "yearly", billing_mode: "expiry", auto_instalments: true, due_date: "2029-04-30", expires_on: "2029-04-30",
    });
  });

  it("adds a one-off service and company from the phone", async () => {
    functions.service_type_for = () => "t2";
    functions.company_for = () => "company1";
    await openPolicies();
    await press("Add policy");
    await press(/^Client: /);
    await press("Asha");
    await press(/^Service type: /);
    await press("Passport");
    expect(screen.queryByText("Expires on")).toBeNull();
    type("Company name", "Branch One");
    type("Reference number", "PP-1");
    type("Amount (₹)", "500");
    await press("Create service");
    expect(sentWith("POST")[0].body).toMatchObject({
      insurance_type_id: "t2", insurer_id: "company1", frequency: "single", auto_instalments: true,
      billing_mode: "once", due_date: "2026-12-23", policy_number: "PP-1", expires_on: null,
    });
  });

  it("asks for a client and a service type before it saves", async () => {
    await openPolicies();
    await press("Add policy");
    await press("Create policy");
    expect(screen.getByText("Choose a client.")).toBeTruthy();
    await press(/^Client: /);
    await press("Asha");
    await press("Create policy");
    expect(screen.getByText("Choose a service type.")).toBeTruthy();
    expect(sentWith("POST")).toEqual([]);
  });

  it("refuses an unclear premium, and saves a policy without premium and dates", async () => {
    await openPolicies();
    await press("Add policy");
    await press(/^Client: /);
    await press("Asha");
    await press(/^Service type: /);
    await press("Health");
    type("Premium (₹)", "-75");
    await press("Create policy");
    expect(screen.getAllByText(AMOUNT_HELP).length).toBeGreaterThan(0);
    expect(sentWith("POST")).toEqual([]);

    type("Premium (₹)", "");
    await press("Create policy");
    expect(sentWith("POST")[0]).toMatchObject({
      table: "policies",
      body: {
        client_id: "c1",
        insurance_type_id: "t2",
        premium_amount: null,
        signed_on: null,
        expires_on: null,
        status: "active",
      },
    });
    expect(screen.getByText("Health (no number) · —")).toBeTruthy();
  });

  it("clears the expiry date in the database and leaves the rest as it was", async () => {
    tables.policies = [policy()];
    await openPolicy();
    expect(screen.getByText("Expires: 14 Dec 2026")).toBeTruthy();
    await press("Edit");
    await press("Clear");
    expect(screen.queryByText("Signed on")).toBeNull();
    await press("Save changes");
    // Nothing else is sent, so that what another device has changed about the policy stays.
    expect(sentWith("PATCH")[0].body).toEqual({ expires_on: null });
    expect(screen.getByText("Expires: —")).toBeTruthy();
  });

  it("shows and saves a policy that was made without a premium", async () => {
    tables.policies = [policy({ premium_amount: null, signed_on: null, expires_on: null, policy_number: null })];
    await openPolicies();
    expect(screen.getByText("Motor (no number) · —")).toBeTruthy();
    await press("Asha");
    expect(screen.getByText("Premium: —")).toBeTruthy();
    expect(screen.queryByText(/null|undefined|NaN/)).toBeNull();
    await press("Edit");
    type("Policy number", "POL-1");
    await press("Save changes");
    expect(sentWith("PATCH")[0]).toMatchObject({ params: { premium_amount: "is.null" }, body: { policy_number: "POL-1" } });
  });

  it("keeps a premium and a status that were changed while the form was open, and loads them on request", async () => {
    tables.policies = [policy({ status: "active" })];
    await openPolicy();
    await press("Edit");
    type("Policy number", "POL-9");
    Object.assign(tables.policies[0], { premium_amount: 1500, status: "inactive" });
    await press("Save changes");
    expect(screen.getByText(/^This policy was changed in the meantime\. Nothing was saved, .* Premium: ₹1,500, Policy status: Inactive\.$/)).toBeTruthy();
    expect(tables.policies[0]).toMatchObject({ premium_amount: 1500, status: "inactive", policy_number: "POL-1" });
    expect(screen.getByLabelText("Policy number").props.value).toBe("POL-9");

    await press("Load the changes");
    expect(screen.getByLabelText("Premium (₹)").props.value).toBe("1500");
    await press("Save changes");
    expect(tables.policies[0]).toMatchObject({ premium_amount: 1500, status: "inactive", policy_number: "POL-9" });
  });

  it("saves another frequency once when only the answer was lost", async () => {
    tables.policies = [policy({ frequency: "monthly", due_date: "2027-01-05" })];
    await openPolicy();
    await press("Edit");
    await press(/^Frequency/);
    await press("Quarterly");
    loseAnswers("PATCH policies");
    await press("Save changes");
    expect(screen.getByText("Could not reach the server. Check your connection and try again.")).toBeTruthy();
    repair();
    // The database moves the first day on when it changes the frequency.
    tables.policies[0].due_date = "2027-02-05";
    await press("Save changes");
    expect(sentWith("PATCH").map(({ body }) => body)).toEqual([{ frequency: "quarterly" }]);
    expect(tables.policies[0].due_date).toBe("2027-02-05");
  });

  it("still says how it went when the agent has left the page or its form while it was saving", async () => {
    const payment = { id: "y1", status: "pending", amount_due: 12000, amount_paid: 0, paid_on: null, due_date: "2026-12-15" };
    tables.payments = [payment];
    tables.policies = [policy({ payments: [payment] })];
    await openPolicy();
    breakDown("PATCH payments");
    answerAfter(3);
    await press("Mark paid");
    await goBack();
    await pass(6);
    expect(screen.queryByText("Add payment")).toBeNull();
    expect(screen.getByText("Could not mark ₹12,000 from Asha as paid. The database is being repaired.")).toBeTruthy();

    breakDown("PATCH policies");
    answer();
    tables.policies[0].payments = [];
    await press("Asha");
    await press("Edit");
    type("Policy number", "POL-9");
    answerAfter(3);
    await press("Save changes");
    await goBack();
    await pass(6);
    expect(screen.getByText("The form was closed while it was saving. The database is being repaired.")).toBeTruthy();
  });

  it("marks a payment as paid on the policy page, and undoes it", async () => {
    const payment = { id: "y1", status: "pending", amount_due: 12000, amount_paid: 0, paid_on: null, due_date: "2026-12-15" };
    tables.payments = [payment];
    tables.policies = [policy({ payments: [payment] })];
    await openPolicy();
    await press("Mark paid");
    expect(screen.getByText("Paid 23 Dec 2026")).toBeTruthy();
    expect(sentWith("PATCH")[0].body).toEqual({ status: "paid", amount_paid: 12000, paid_on: "2026-12-23" });
    await press("Undo");
    expect(screen.getByText("Due 15 Dec 2026")).toBeTruthy();
    expect(payment).toMatchObject({ status: "pending", amount_paid: 0, paid_on: null });
  });

  it("lists every policy when there are more than 1,000", async () => {
    tables.policies = Array.from({ length: 1000 }, (_, i) => policy({ id: `p${i}` })).concat(policy({ id: "oldest", created_at: "2020-01-01" }));
    await openPolicies();
    const { data } = screen.UNSAFE_getByType(FlatList).props;
    expect(data).toHaveLength(1001);
    expect(data.at(-1).id).toBe("oldest");
  });

  it.each(["policies", "insurance_types"])("shows why a page could not load its %s", async (table) => {
    await openPolicies();
    breakDown(`GET ${table}`);
    await (table === "policies" ? openTab("Today").then(() => openTab("Policies")) : press("Add policy"));
    expect(screen.getAllByText("The database is being repaired.").length).toBeGreaterThan(0);
    expect(screen.queryByText("There are no service types yet. Add them in the PolicyDesk web app.")).toBeNull();

    repair();
    await press("Try again");
    expect(screen.queryByText("The database is being repaired.")).toBeNull();
  });
});
