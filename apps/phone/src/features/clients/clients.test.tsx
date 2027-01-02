import { fireEvent, screen } from "@testing-library/react-native";
import { AppState, FlatList, Linking } from "react-native";
import {
  answer, answerAfter, breakDown, neverAnswer, openApp, openTab, pass, press, repair, sent, sentWith, tables, type, useTestApp,
} from "../test-app";

const asha = () => ({
  id: "c1",
  name: "Asha Patel",
  phone: "98765 43210",
  email: "asha@example.com",
  notes: "Pays by UPI",
  created_at: "2026-12-01T00:00:00Z",
  policies: [
    {
      id: "p1",
      policy_number: "POL-1",
      premium_amount: 12000,
      status: "active",
      insurance_types: { name: "Motor" },
      payments: [
        { status: "pending", amount_due: 12000, amount_paid: 2000 },
        { status: "paid", amount_due: 12000, amount_paid: 12000 },
      ],
    },
    {
      id: "p2",
      policy_number: null,
      premium_amount: null,
      status: "inactive",
      insurance_types: { name: "Health" },
      payments: [{ status: "paid", amount_due: 5000, amount_paid: 4000 }],
    },
  ],
});

async function openClients() {
  await openApp();
  await openTab("Clients");
}

describe("clients", () => {
  useTestApp();

  it("asks for a name and a phone number before it saves", async () => {
    await openClients();
    await press("Add client");
    await press("Create client");
    expect(screen.getByText("Name is required.")).toBeTruthy();
    type("Name", " Jane Doe ");
    await press("Create client");
    expect(screen.getByText("Phone is required.")).toBeTruthy();
    expect(sentWith("POST")).toEqual([]);
  });

  it("adds a client and goes back to the list, which shows it", async () => {
    await openClients();
    await press("Add client");
    type("Name", " Jane Doe ");
    type("Phone", "98111 22334");
    type("Customer ID", " TN-001 ");
    type("Email", "jane@example.com");
    await press("Create client");
    expect(sentWith("POST")[0]).toMatchObject({
      table: "clients",
      body: { name: "Jane Doe", customer_id: "TN-001", phone: "98111 22334", email: "jane@example.com", notes: null },
    });
    expect(screen.queryByLabelText("Name")).toBeNull();
    expect(screen.getByText("Jane Doe")).toBeTruthy();
  });

  it("saves one client when it is pressed twice", async () => {
    await openClients();
    await press("Add client");
    type("Name", "Jane Doe");
    type("Phone", "98111 22334");
    fireEvent.press(screen.getByRole("button", { name: "Create client" }));
    await press("Create client");
    expect(sentWith("POST")).toHaveLength(1);
  });

  it("empties the email and notes in the database when they are cleared", async () => {
    tables.clients = [asha()];
    await openClients();
    await press("Asha Patel");
    await press("Edit");
    expect(screen.getByLabelText("Notes").props.value).toBe("Pays by UPI");
    type("Email", "");
    type("Notes", "  ");
    await press("Save changes");
    expect(sentWith("PATCH")[0]).toMatchObject({
      params: { id: "eq.c1" },
      body: { email: null, notes: null },
    });
    expect(screen.getByText("No email")).toBeTruthy();
  });

  it("shows the client's own policies with their real service type and what is still owed", async () => {
    tables.clients = [asha()];
    await openClients();
    await press("Asha Patel");

    expect(screen.getByText("Motor POL-1")).toBeTruthy();
    expect(screen.getByText("Premium ₹12,000, active")).toBeTruthy();
    expect(screen.getByText("Health (no number)")).toBeTruthy();
    expect(screen.getByText("Premium —, inactive")).toBeTruthy();
    expect(screen.queryByText(/Unknown|null/)).toBeNull();

    expect(screen.getByText("Motor POL-1: ₹10,000 remaining")).toBeTruthy();
    expect(screen.getByText("Paid: ₹14,000 of ₹24,000")).toBeTruthy();
    // A payment marked as paid is settled, even when less was received.
    expect(screen.getByText("Health (no number): ₹0 remaining")).toBeTruthy();
    expect(screen.getByText(/Total remaining:/)).toHaveTextContent("Total remaining: ₹10,000");

    const [request] = sent.slice(-1);
    expect(request).toMatchObject({ table: "clients", params: { id: "eq.c1" } });
  });

  it("says who belongs to the family of a client and who is its contact", async () => {
    const family = { name: "Patel", contact_client_id: "c2", clients: [{ id: "c1", name: "Asha Patel" }, { id: "c2", name: "Ravi Patel" }] };
    tables.clients = [{ ...asha(), families: family }];
    await openClients();
    await press("Asha Patel");
    expect(screen.getByText("Family: Patel, with Ravi Patel. Contact: Ravi Patel")).toBeTruthy();
  });

  it("says nothing about a family when there is none", async () => {
    tables.clients = [asha()];
    await openClients();
    await press("Asha Patel");
    expect(screen.queryByText(/^Family/)).toBeNull();
  });

  it("lists every client when there are more than 1,000", async () => {
    tables.clients = Array.from({ length: 2300 }, (_, i) => ({ id: `c${i}`, name: `Client ${i}`, created_at: "2026-12-01" }));
    await openClients();
    const { data } = screen.UNSAFE_getByType(FlatList).props;
    expect(new Set(data.map(({ id }: { id: string }) => id)).size).toBe(2300);
  });

  const list = () => screen.UNSAFE_getAllByType(FlatList).at(-1)!;
  const names = () => list().props.data.map(({ name }: { name: string }) => name);

  const open = (due_date: string | null, amount_due: number | null = 1000) =>
    ({ status: "pending", due_date, amount_due, amount_paid: 0 });
  const withPayments = (name: string, ...payments: object[]) =>
    ({ id: name, name, phone: "98765 43210", policies: [{ policy_number: null, payments }] });

  it("says what each client owes and since when", async () => {
    tables.clients = [
      withPayments("Lata", open("2026-12-13", 700), open("2026-12-20", 300), open("2027-01-04", 5000)),
      withPayments("Next", open("2027-01-04", 2000), open("2027-02-04", 2000)),
      withPayments("Settled", { ...open("2026-12-01"), status: "paid", amount_paid: 1000 }),
      withPayments("Without amount", open("2026-12-22", null)),
      { id: "new", name: "New", phone: "98111 22334" },
    ];
    await openClients();
    for (const [name, ...facts] of [
      ["Lata", "₹1,000", "10 days late"],
      ["Next", "₹2,000", "Due 4 Jan 2027"],
      ["Settled", "Nothing to pay"],
      ["Without amount", "No amount", "1 day late"],
      ["New", "98111 22334", "No policy yet"],
    ]) {
      const row = screen.getByRole("button", { name: new RegExp(`^${name}`) });
      for (const fact of facts) expect(row).toHaveTextContent(new RegExp(fact));
    }
  });

  it("lists clients from A to Z, and the late ones with the oldest debt first", async () => {
    tables.clients = [
      withPayments("Chetan", open("2026-11-01")),
      withPayments("Asha", open("2026-12-20")),
      withPayments("Bela", open("2027-01-04")),
    ];
    await openClients();
    expect(names()).toEqual(["Asha", "Bela", "Chetan"]);
    await press("Late");
    expect(names()).toEqual(["Chetan", "Asha"]);

    type("Search clients", "Bela");
    await pass(1);
    expect(screen.getByText("No late clients match your search")).toBeTruthy();
  });

  it.each([
    ["asha", ["Asha Patel"]],
    ["9876543210", ["Asha Patel"]],
    ["+91 98765-43210", ["Asha Patel"]],
    ["098765", ["Asha Patel"]],
    ["+91 987", ["Asha Patel"]],
    ["22334", ["Bela Shah"]],
    ["pol - 1", ["Asha Patel"]],
    ["lic 77/b", ["Bela Shah"]],
    ["asha@", ["Asha Patel"]],
    ["9999", []],
  ])("finds clients by name, number or policy: %p", async (search, found) => {
    tables.clients = [
      asha(),
      { id: "c2", name: "Bela Shah", phone: "+919811122334", policies: [{ policy_number: "LIC77/B", payments: [] }] },
    ];
    await openClients();
    type("Search clients", search);
    await pass(1);
    if (found.length > 0) expect(names()).toEqual(found);
    else expect(screen.getByText("No clients match your search")).toBeTruthy();
  });

  it("draws the most urgent policy of the clients on the screen, and asks for others when they come up", async () => {
    // As many as the list starts with, and one more below them.
    const first = ["Asha", ...Array.from({ length: 11 }, (_, i) => `Client${i + 10}`)];
    tables.clients = [...first, "Zoya"].map((name) => withPayments(name, open("2026-12-13")));
    const policy = (client_id: string, name: string, due_date: string) =>
      ({ client_id, frequency: "yearly", insurance_types: { name }, payments: [open(due_date)] });
    tables.policies = [policy("Asha", "Motor", "2027-03-01"), policy("Asha", "Health", "2026-12-13"), policy("Zoya", "Life", "2026-12-13")];
    await openClients();
    await pass(1);
    expect(sent.at(-1)).toMatchObject({ table: "policies", params: { client_id: `in.(${first})` } });
    const [drawing, ...others] = screen.UNSAFE_getAllByProps({ typeName: "Health", size: 52 });
    expect(drawing.props.facts).toEqual({ years: 0, ring: "late", daysLate: 10 });
    expect(screen.UNSAFE_queryAllByProps({ typeName: "Life" })).toEqual([]);
    expect(others.every(({ props }) => props.facts === drawing.props.facts)).toBe(true);

    fireEvent(list(), "viewableItemsChanged", { viewableItems: [{ item: tables.clients[12] }] });
    await pass(1);
    expect(sent.at(-1)).toMatchObject({ table: "policies", params: { client_id: "in.(Zoya)" } });
  });

  it("calls a client or opens a chat from the phone number", async () => {
    tables.clients = [asha()];
    const openURL = jest.spyOn(Linking, "openURL").mockResolvedValue(true);
    await openClients();
    await press(/^Asha Patel/);
    await press("Phone: 98765 43210");
    await press("Call");
    expect(openURL).toHaveBeenLastCalledWith("tel:+919876543210");

    await press("Phone: 98765 43210");
    await press("Open WhatsApp");
    expect(openURL).toHaveBeenLastCalledWith("https://wa.me/919876543210");
    expect(screen.queryByText("Open WhatsApp")).toBeNull();
  });

  it.each([
    ["98765\u201143210", "+919876543210"],
    ["98765 \u2013 43210", "+919876543210"],
    ["98765 43210 98111 22334", "9876543210"],
    ["98765 43210 - 98111 22334", "9876543210"],
    ["Office 2: 98765 43210", "9876543210"],
  ])("calls one whole number for %s", async (phone, number) => {
    tables.clients = [{ ...asha(), phone }];
    const openURL = jest.spyOn(Linking, "openURL").mockResolvedValue(true);
    await openClients();
    await press(/^Asha Patel/);
    await press(/^Phone: /);
    await press("Call");
    expect(openURL).toHaveBeenLastCalledWith(`tel:${number}`);
  });

  it("keeps what was changed elsewhere while the form was open, also after coming back to the app", async () => {
    tables.clients = [asha()];
    const resume = jest.spyOn(AppState, "addEventListener");
    await openClients();
    await press("Asha Patel");
    await press("Edit");
    type("Name", "Asha P.");
    type("Email", "new@example.test");
    Object.assign(tables.clients[0], { name: "Asha Devi" });
    resume.mock.calls.at(-1)![1]("active");
    await pass(1);
    expect(screen.getByLabelText("Name").props.value).toBe("Asha P.");
    await press("Save changes");
    expect(screen.getByText(/Nothing was saved, and what you typed is still here\. It says now: Client name: Asha Devi\./)).toBeTruthy();
    expect(tables.clients[0]).toMatchObject({ name: "Asha Devi", email: asha().email });

    await press("Load the changes");
    expect(screen.getByLabelText("Name").props.value).toBe("Asha Devi");
    expect(screen.getByLabelText("Email").props.value).toBe("new@example.test");
    await press("Save changes");
    expect(tables.clients[0]).toMatchObject({ name: "Asha Devi", email: "new@example.test" });
  });

  it("offers WhatsApp only for one complete number, and says when an app does not open", async () => {
    tables.clients = [{ ...asha(), phone: "98765 43210 / 98111 22334" }];
    const openURL = jest.spyOn(Linking, "openURL").mockRejectedValue(new Error("No app"));
    await openClients();
    await press(/^Asha Patel/);
    await press(/^Phone: /);
    expect(screen.queryByText("Open WhatsApp")).toBeNull();
    await press("Call");
    expect(openURL).toHaveBeenLastCalledWith("tel:9876543210");
    expect(screen.getByText("The phone app could not be opened on this device.")).toBeTruthy();
  });

  it("shows why it could not load instead of saying there are no clients", async () => {
    breakDown("GET clients");
    await openClients();
    expect(screen.queryByText("No clients yet")).toBeNull();
    expect(screen.getAllByText("The database is being repaired.").length).toBeGreaterThan(0);

    repair();
    await press("Try again");
    expect(screen.getByText("No clients yet")).toBeTruthy();
  });

  const UNREACHABLE = "Could not reach the server. Check your connection and try again.";

  it("gives up a request that is never answered, and tries again when asked", async () => {
    tables.clients = [asha()];
    await openApp();
    const given = neverAnswer();
    await openTab("Clients");
    await pass(20);
    expect(screen.getByText(UNREACHABLE)).toBeTruthy();
    expect(screen.queryByLabelText("Loading")).toBeNull();
    expect(given.up).toBe(1);

    answer();
    await press("Try again");
    expect(screen.queryByText(UNREACHABLE)).toBeNull();
    expect(screen.getByText("Asha Patel")).toBeTruthy();
  });

  it("does not let an old answer replace a newer one", async () => {
    await openApp();
    answerAfter(10);
    await openTab("Clients");
    await openTab("Today");
    tables.clients = [asha()];
    answer();
    await openTab("Clients");
    expect(screen.getByText("Asha Patel")).toBeTruthy();
    tables.clients = [];
    await pass(15);
    expect(screen.getByText("Asha Patel")).toBeTruthy();
    expect(screen.queryByText(UNREACHABLE)).toBeNull();
  });

  it("stops waiting for a save that is never answered", async () => {
    await openClients();
    await press("Add client");
    type("Name", "Jane Doe");
    type("Phone", "98111 22334");
    neverAnswer();
    await press("Create client");
    await pass(20);
    expect(screen.getByText(UNREACHABLE)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Create client" })).toBeEnabled();
  });

  it("shows why a client's page could not load", async () => {
    tables.clients = [asha()];
    await openClients();
    breakDown("GET clients");
    await press("Asha Patel");
    expect(screen.getByText("The database is being repaired.")).toBeTruthy();
    expect(screen.queryByLabelText("Loading")).toBeNull();

    repair();
    await press("Try again");
    expect(screen.getByText("Phone: 98765 43210")).toBeTruthy();
  });
});
