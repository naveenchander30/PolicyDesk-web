import { fireEvent, screen } from "@testing-library/react-native";
import { Linking } from "react-native";
import {
  answerAfter, breakDown, functions, goBack, loseAnswers, openApp, openTab, pass, pickDay, press, repair, sentWith, tables, type, useTestApp,
} from "../test-app";

const policy = (other = {}) => ({
  id: "p1", client_id: "c1", insurance_type_id: "t1", policy_number: "POL-1", premium_amount: 1000, frequency: "monthly",
  due_date: "2026-12-05", starts_on: null, signed_on: null, expires_on: "2027-01-10", last_premium_on: null,
  auto_instalments: true, grace_days: null, status: "active", insurance_types: { name: "Life", category: "life" },
  clients: { name: "Asha" }, payments: [], ...other,
});

const nothing = { added: [], removed: [], changed: [], counted: [], near: [], missed: [], next_day: null };
const asked = () => sentWith("RPC").filter(({ table }) => table === "preview_instalments");
const turn = (label: string, value: boolean) => fireEvent(screen.getByLabelText(label), "valueChange", value);

async function openPolicy() {
  await openApp();
  await openTab("Policies");
  await press("Asha");
}

describe("instalments", () => {
  useTestApp();

  beforeEach(() => {
    tables.clients = [{ id: "c1", name: "Asha", phone: "98765 43210" }];
    tables.insurance_types = [{ id: "t1", name: "Life", category: "life" }];
    tables.policies = [policy()];
  });

  it("creates payments only when asked to, and shows first which ones", async () => {
    functions.preview_instalments = () => ({
      ...nothing,
      added: [{ due_date: "2026-12-05", amount_due: 1000 }, { due_date: "2027-01-05", amount_due: 1000 }],
      counted: [{ due_date: "2027-01-08", amount_due: 1000 }],
      next_day: "2027-03-05",
    });
    await openApp();
    await openTab("Policies");
    await press("Add policy");
    expect(screen.queryByText("Signed on")).toBeNull();
    expect(screen.queryByText("Due date")).toBeNull();
    await press(/^Client: /);
    await press("Asha");
    await press(/^Service type: /);
    await press("Life");
    type("Premium (₹)", "1,000");
    await press(/^Frequency: /);
    await press("Monthly");
    expect(asked()).toEqual([]);

    await press("Create policy");
    expect(screen.getByText("Enter the expiry date to schedule payments.")).toBeTruthy();
    expect(sentWith("POST")).toEqual([]);

    await pickDay("Starts on", "2026-11-05");
    expect(screen.getByLabelText("Expires on: 5 Nov 2027")).toBeTruthy();
    await pass(1);
    expect(asked().at(-1)?.body).toMatchObject({ p_policy: { client_id: "c1", insurance_type_id: "t1", due_date: "2027-01-05" } });
    expect(screen.getByText("Adds 2 payments: ₹1,000 due 5 Dec 2026 and 5 Jan 2027.")).toBeTruthy();
    await press("Create policy");
    expect(sentWith("POST")[0].body).toMatchObject({ auto_instalments: true, due_date: "2027-01-05", frequency: "monthly" });
  });

  it("asks what a change would do, and says so in words", async () => {
    functions.preview_instalments = () => ({
      ...nothing,
      added: ["2026-12-05", "2027-01-05"].map((due_date) => ({ due_date, amount_due: 1000 })),
      counted: [{ due_date: "2027-01-08", amount_due: 1000 }],
      next_day: "2027-03-05",
    });
    await openPolicy();
    await press("Edit");
    await pass(1);
    expect(asked().at(-1)?.body).toMatchObject({ p_policy: { id: "p1", premium_amount: 1000, due_date: "2026-12-05", auto_instalments: true } });
    expect(screen.getByText("Adds 2 payments: ₹1,000 due 5 Dec 2026 and 5 Jan 2027.")).toBeTruthy();
    expect(screen.getByText("Your payment due 8 Jan 2027 counts as one of them.")).toBeTruthy();
    expect(screen.getByText("The next one is due 5 Mar 2027.")).toBeTruthy();
    expect(screen.getByText("One of them is already overdue. If it was paid, choose a later first day.")).toBeTruthy();

    functions.preview_instalments = () => ({ ...nothing, removed: [{ due_date: "2027-01-05", amount_due: 1000 }] });
    turn("Create the payments for me", false);
    expect(screen.queryByText(/^Adds/)).toBeNull();
    await pass(1);
    expect(screen.getByText("Removes 1 payment not paid yet: ₹1,000 due 5 Jan 2027.")).toBeTruthy();

    await press("Save changes");
    expect(sentWith("PATCH")[0].body).toEqual({ auto_instalments: false });
  });

  it("says why there is no preview, and still saves", async () => {
    functions.preview_instalments = () => nothing;
    breakDown("RPC preview_instalments");
    await openPolicy();
    await press("Edit");
    await pass(1);
    expect(screen.getByText("The database is being repaired.")).toBeTruthy();
    expect(screen.queryByText("No payment changes.")).toBeNull();
    type("Policy number", "POL-9");
    await pass(1);
    await press("Save changes");
    expect(sentWith("PATCH")).toHaveLength(1);
  });

  it("knows the usual days to pay late, and takes the agent's own number", async () => {
    functions.preview_instalments = () => nothing;
    await openPolicy();
    await press("Edit");
    expect(screen.getByLabelText("Days to pay late")).toHaveProp("placeholder", "15");
    type("Days to pay late", "7.5");
    await press("Save changes");
    expect(screen.getByText("Enter the days to pay late as a number, like 30.")).toBeTruthy();
    type("Days to pay late", "0");
    await press("Save changes");
    expect(sentWith("PATCH")[0].body).toMatchObject({ grace_days: 0 });
  });

  const created = () => sentWith("RPC").filter(({ table }) => table === "ensure_instalments");

  it("creates what is due once when the app opens", async () => {
    await openApp();
    await openTab("Clients");
    await openTab("Today");
    expect(created()).toHaveLength(1);
    expect(screen.queryByText(/^Creating the new payments/)).toBeNull();
  });

  it("asks until nothing is left to create, does not hold up Today meanwhile, and then shows the new sums", async () => {
    const parts = [300, 300, 12, 0];
    functions.ensure_instalments = () => {
      const part = parts.shift();
      if (part === 0) tables.payments = [{ id: "n1", policy_id: "p1", status: "pending", due_date: "2026-12-20", amount_due: 700, amount_paid: 0 }];
      return part;
    };
    answerAfter(2);
    await openApp();
    await pass(1);
    // The figures are there after the first answers, while three more parts are on their way.
    expect(screen.getByText("Active policies")).toBeTruthy();
    expect(screen.getByText("Creating the new payments of your policies. The sums here are not complete yet.")).toBeTruthy();
    expect(screen.getByText("300 created so far.")).toBeTruthy();
    await pass(2);
    expect(screen.getByText("600 created so far.")).toBeTruthy();
    expect(screen.queryAllByText("₹700")).toHaveLength(0);
    // Nobody knows yet that nothing is late.
    expect(screen.queryByText(/^Nothing/)).toBeNull();

    await pass(6);
    expect(created()).toHaveLength(4);
    expect(screen.queryByText(/^Creating the new payments/)).toBeNull();
    expect(screen.getAllByText("₹700").length).toBeGreaterThan(0);
  });

  it("does not go on asking when the answer is not a number", async () => {
    let asked = 0;
    functions.ensure_instalments = () => {
      if (++asked > 5) breakDown("RPC ensure_instalments");
      return null;
    };
    await openApp();
    expect(asked).toBe(1);
    expect(screen.getByText("Active policies")).toBeTruthy();
  });

  it("does not say that nothing is late when the creation failed, only once it is known", async () => {
    tables.payments = [];
    breakDown("RPC ensure_instalments");
    await openApp();
    expect(screen.getByText("Active policies")).toBeTruthy();
    expect(screen.queryByText(/^Nothing/)).toBeNull();
    repair();
    functions.ensure_instalments = () => 0;
    await press("Try again");
    expect(screen.getByText(/^Nothing late/)).toBeTruthy();
    expect(screen.getByText("Nothing to collect")).toBeTruthy();
  });

  it("shows what was created when a later part fails, and goes on with another try", async () => {
    let parts = 0;
    functions.ensure_instalments = () => {
      parts++;
      breakDown("RPC ensure_instalments");
      tables.payments = [{ id: "n1", policy_id: "p1", status: "pending", due_date: "2026-12-20", amount_due: 700, amount_paid: 0 }];
      return 300;
    };
    await openApp();
    const PROBLEM = "New instalments could not be created. Payments may be missing here.";
    expect(parts).toBe(1);
    expect(screen.getByText(PROBLEM)).toBeTruthy();
    expect(screen.getAllByText("₹700").length).toBeGreaterThan(0);
    repair();
    functions.ensure_instalments = () => 0;
    await press("Try again");
    expect(screen.queryByText(PROBLEM)).toBeNull();
  });

  it("says when the agent has another payment close to an instalment, with another amount", async () => {
    functions.preview_instalments = () => ({
      ...nothing,
      added: [{ due_date: "2027-01-05", amount_due: 1000 }],
      near: [{ due_date: "2027-01-08", amount_due: 950 }],
    });
    await openPolicy();
    await press("Edit");
    await pass(1);
    expect(
      screen.getByText("You also have a payment of ₹950 due 8 Jan 2027. If it is this premium, delete one of the two."),
    ).toBeTruthy();
  });

  describe("after a pause", () => {
    const MISSED = "2 payments from the pause are not added: ₹1,000 due 5 Oct 2026 and 5 Nov 2026.";
    const added = () => sentWith("RPC").filter(({ table }) => table === "add_missed_instalments");

    beforeEach(() => {
      functions.preview_instalments = () => ({
        ...nothing, missed: ["2026-10-05", "2026-11-05"].map((due_date) => ({ due_date, amount_due: 1000 })),
      });
      functions.add_missed_instalments = () => {
        tables.policies[0].missed_from = null;
        return 2;
      };
    });

    it("adds the payments of the pause only when the agent asks for them", async () => {
      tables.policies = [policy({ status: "inactive" })];
      await openPolicy();
      await press("Edit");
      turn("Active", true);
      await pass(1);
      expect(screen.getByText(MISSED)).toBeTruthy();
      await press("Save changes");
      expect(sentWith("PATCH")[0].body).toMatchObject({ status: "active" });
      expect(added()).toEqual([]);

      await press("Edit");
      await pass(1);
      turn("Add them as well", true);
      // The preview is asked again after this, and saving does not wait for it.
      type("Policy number", "POL-9");
      fireEvent.press(screen.getByRole("button", { name: "Save changes" }));
      await pass(1);
      expect(added().map(({ body }) => body)).toEqual([{ p_policy_id: "p1" }]);
    });

    it("says that the policy is saved when only the payments of the pause could not be added", async () => {
      await openPolicy();
      await press("Edit");
      await pass(1);
      turn("Add them as well", true);
      breakDown("RPC add_missed_instalments");
      await press("Save changes");
      expect(
        screen.getByText("The policy is saved, but the payments from the pause were not added. The database is being repaired."),
      ).toBeTruthy();
      repair();
      await press("Save changes");
      expect(added()).toHaveLength(2);
    });

    it("offers them on the page of the policy, also later", async () => {
      tables.policies = [policy({ missed_from: "2026-10-01" })];
      await openPolicy();
      expect(screen.getByText(MISSED)).toBeTruthy();
      breakDown("RPC add_missed_instalments");
      await press("Add them");
      expect(screen.getByText("Nothing was added. The database is being repaired.")).toBeTruthy();
      repair();
      await press("Try again");
      expect(screen.getByText("Added 2 payments.")).toBeTruthy();
      expect(screen.queryByText(MISSED)).toBeNull();
    });

    it("does not ask about a pause for a policy that had none", async () => {
      await openPolicy();
      expect(asked()).toEqual([]);
    });
  });

  it("says what other dates change about commission that is noted already", async () => {
    functions.preview_instalments = () => nothing;
    const change = { paid_on: "2026-12-05", amount_paid: 1000, before: { is_first_year: true, amount: 150 }, after: { is_first_year: false, amount: 75 } };
    functions.preview_commission = () => [change, change];
    const commission = () => sentWith("RPC").filter(({ table }) => table === "preview_commission");
    await openPolicy();
    await press("Edit");
    await pass(1);
    expect(commission()).toEqual([]);
    await pickDay("Starts on", "2025-12-05");
    await pass(1);
    expect(commission().at(-1)?.body).toEqual({ p_policy: { id: "p1", starts_on: "2025-12-05", signed_on: null, insurance_type_id: "t1" } });
    expect(
      screen.getByText("Changes the commission of 2 paid premiums: ₹150 → ₹75 (renewal year) for ₹1,000 paid on 5 Dec 2026, and 1 more."),
    ).toBeTruthy();
  });

  it("opens Today also when no instalments could be created, and says that payments may be missing", async () => {
    breakDown("RPC ensure_instalments");
    await openApp();
    const PROBLEM = "New instalments could not be created. Payments may be missing here.";
    expect(screen.getByText(PROBLEM)).toBeTruthy();
    expect(screen.getByText("Active policies")).toBeTruthy();
    repair();
    await press("Try again");
    expect(screen.queryByText(PROBLEM)).toBeNull();
  });
});

describe("days to pay late", () => {
  useTestApp();

  const HELP = "These are the usual rules in India, and no promise of cover. The policy document and the insurer decide.";
  const late = { id: "y1", policy_id: "p1", status: "pending", amount_due: 1000, amount_paid: 0, paid_on: null, due_date: "2026-12-16" };

  beforeEach(() => {
    const full = policy({ payments: [late] });
    tables.clients = [{ id: "c1", name: "Asha", phone: "98765 43210", policies: [full] }];
    tables.policies = [full];
    tables.payments = [{ ...late, policies: { ...full, clients: { id: "c1", name: "Asha" } } }];
  });

  it("is a guide on Today, on the client and on the policy, always with its limits", async () => {
    await openApp();
    expect(screen.getByText("8 days left to pay late")).toBeTruthy();
    expect(screen.getByText(`The days left are a guide. ${HELP}`)).toBeTruthy();

    const FULL = "Usually 8 days left to pay, until 31 Dec 2026.";
    await openTab("Policies");
    await press("Asha");
    expect(screen.getByText(FULL)).toBeTruthy();
    expect(screen.getAllByText(HELP).length).toBeGreaterThan(0);

    await goBack();
    await openTab("Clients");
    await press("Asha");
    expect(screen.getByText(FULL)).toBeTruthy();
  });

  it("says nothing when no payment is late", async () => {
    late.due_date = "2026-12-24";
    await openApp();
    expect(screen.queryByText(/pay late/)).toBeNull();
    expect(screen.queryByText(/no promise of cover/)).toBeNull();
    late.due_date = "2026-12-16";
  });
});

describe("policies that end", () => {
  useTestApp();

  const renewal = (policy_id: string, client_name: string, expires_on: string, client_phone = "98765 43210") => ({
    policy_id, client_name, expires_on, client_phone, client_id: "c1", policy_number: "POL-1", premium_amount: 1000,
    insurance_type: "Life",
  });

  beforeEach(() => {
    tables.clients = [{ id: "c1", name: "Asha", phone: "98765 43210" }];
    tables.insurance_types = [{ id: "t1", name: "Life", category: "life" }];
    tables.policies = [policy()];
    functions.open_renewals = () => [renewal("p2", "Bela", "2026-12-20", "none"), renewal("p1", "Asha", "2027-01-10")];
    functions.preview_instalments = () => nothing;
  });

  it("are announced on Today, which leads to their list", async () => {
    await openApp();
    expect(screen.getByText("1 policy ends soon, on 10 Jan 2027. 1 ended without a renewal.")).toBeTruthy();
    expect(sentWith("RPC").find(({ table }) => table === "open_renewals")?.body).toEqual({ p_from: "2026-09-24", p_until: "2027-02-06" });
    await press("Renewals");
    expect(screen.getByText("Ends on 10 Jan 2027")).toBeTruthy();
    expect(screen.getByText("Ended on 20 Dec 2026")).toBeTruthy();
  });

  it("do not keep Today closed when they cannot be loaded, and never look like none", async () => {
    breakDown("RPC open_renewals");
    await openApp();
    expect(screen.getByText("Could not look for policies that end.")).toBeTruthy();
    expect(screen.getByText("Active policies")).toBeTruthy();
    await openTab("Policies");
    await press("Ending");
    expect(screen.queryByText("No policy ends in the next 45 days.")).toBeNull();
    repair();
    functions.open_renewals = () => [];
    await press("Try again");
    expect(screen.getByText("No policy ends in the next 45 days.")).toBeTruthy();
  });

  async function openRenewal(client: string) {
    await openApp();
    await openTab("Policies");
    await press("Ending");
    await press(`Renew Life POL-1 of ${client}`);
  }

  it("get a ready message, only when the client has a number for WhatsApp", async () => {
    const openURL = jest.spyOn(Linking, "openURL").mockResolvedValue(true);
    await openRenewal("Asha");
    await press("Ask on WhatsApp");
    const [url] = openURL.mock.lastCall!;
    expect(url).toMatch(/^https:\/\/wa\.me\/919876543210\?text=/);
    expect(decodeURIComponent(url)).toContain("Hello Asha, your Life policy POL-1 ends on 10 Jan 2027.");

    await press("Renew Life POL-1 of Bela");
    expect(screen.getByText("Not renewing")).toBeTruthy();
    expect(screen.queryByText("Ask on WhatsApp")).toBeNull();
  });

  it("are followed by a new policy that starts the day after, with the same insurer and vehicle", async () => {
    tables.policies = [policy({ insurer_id: "i1", vehicle_number: "KA 01 AB 1234" })];
    await openRenewal("Asha");
    await press("New policy");
    expect(screen.getByText("Follows Life POL-1, until 10 Jan 2027.")).toBeTruthy();
    expect(screen.getByLabelText("Policy number")).toHaveProp("value", "");
    type("Policy number", "POL-2");
    await press("Create policy");
    expect(sentWith("POST")[0].body).toMatchObject({
      renews_policy_id: "p1", policy_number: "POL-2", starts_on: "2027-01-11", due_date: "2027-02-10", expires_on: "2028-01-10",
      premium_amount: 1000, auto_instalments: true, status: "active", insurer_id: "i1", vehicle_number: "KA 01 AB 1234",
    });
    expect(screen.getByText("Ends on 10 Jan 2027")).toBeTruthy();
  });

  it("leave the list when the client does not renew, and come back with Undo", async () => {
    await openRenewal("Asha");
    await press("Not renewing");
    expect(sentWith("PATCH")[0]).toMatchObject({
      params: { id: "eq.p1", expires_on: "eq.2027-01-10" },
      body: { renewal_closed_for: "2027-01-10" },
    });
    expect(screen.getByText("Asha does not renew Life POL-1.")).toBeTruthy();
    await press("Undo");
    expect(sentWith("PATCH")[1].body).toEqual({ renewal_closed_for: null });
    expect(screen.getByText("Life POL-1 of Asha is on the list again.")).toBeTruthy();
  });

  it("say so when the answer was lost, with a way to try again and a way back", async () => {
    await openRenewal("Asha");
    loseAnswers("PATCH policies");
    await press("Not renewing");
    expect(tables.policies[0].renewal_closed_for).toBe("2027-01-10");
    expect(screen.getByText(/^Not sure whether Life POL-1 of Asha left the list\. Could not reach the server\./)).toBeTruthy();
    repair();
    await press("Try again");
    expect(screen.getByText("Asha does not renew Life POL-1.")).toBeTruthy();

    loseAnswers("PATCH policies");
    await press("Undo");
    expect(screen.getByText(/^Not sure whether Life POL-1 of Asha is on the list again\./)).toBeTruthy();
    repair();
    await press("Try again");
    expect(tables.policies[0].renewal_closed_for).toBeNull();
  });

  it("say in plain words that another device has renewed the policy already", async () => {
    await openRenewal("Asha");
    await press("New policy");
    breakDown("POST policies", 'duplicate key value violates unique constraint "idx_policies_renews"', "23505");
    await press("Create policy");
    expect(screen.getByText(/renewed already/)).toBeTruthy();
    expect(screen.queryByText(/idx_policies_renews/)).toBeNull();
  });
});
