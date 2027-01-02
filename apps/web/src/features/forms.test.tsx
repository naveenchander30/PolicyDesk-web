import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AMOUNT_HELP } from "@policydesk/shared/money";
import { fakeDataApi, uuid } from "@/test/fake-data-api";
import { ClientForm } from "./clients/client-form";
import { InsuranceTypeForm } from "./insurance-types/insurance-type-form";
import { PaymentForm } from "./payments/payment-form";
import { PolicyForm } from "./policies/policy-form";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push, refresh: vi.fn() }) }));

const client = { id: uuid(1), name: "Asha", phone: "98765 43210", created_at: "2026-01-01T00:00:00Z" };
const motor = { id: uuid(20), name: "Motor", created_at: "2026-01-01T00:00:00Z" };
const policy = {
  id: uuid(10),
  client_id: client.id,
  insurance_type_id: motor.id,
  policy_number: "POL-1",
  premium_amount: 25500.5,
  due_date: "2027-03-04",
  frequency: "yearly",
  status: "active",
  created_at: "2026-01-01T00:00:00Z",
  clients: client,
  insurance_types: motor
};

let api: ReturnType<typeof fakeDataApi>;

const type = (label: string, text: string) => fireEvent.change(screen.getByLabelText(label), { target: { value: text } });
const press = (name: string) => userEvent.click(screen.getByRole("button", { name }));

describe("forms", () => {
  beforeEach(() => {
    push.mockReset();
    api = fakeDataApi({ clients: [], insurance_types: [], policies: [{ ...policy }], payments: [] });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe("add payment", () => {
    beforeEach(() => {
      render(<PaymentForm policy={policy} />);
    });

    it("shows how the amount was understood and saves exactly that", async () => {
      type("Amount due (₹)", "1,50,000");
      expect(screen.getByText("₹1,50,000")).toBeInTheDocument();

      type("Due date", "2027-01-15");
      await press("Add payment");

      expect(api.tables.payments).toMatchObject([{ policy_id: policy.id, amount_due: 150000, due_date: "2027-01-15" }]);
      expect(push).toHaveBeenCalledWith(`/policies/${policy.id}`);
    });

    it.each(["", "-75", "15,00", "abc"])("refuses %j as an amount and saves nothing", async (amount) => {
      type("Amount due (₹)", amount);
      type("Due date", "2027-01-15");
      await press("Add payment");

      expect(screen.getByRole("alert")).toHaveTextContent(AMOUNT_HELP);
      expect(api.requests).toEqual([]);
    });

    it("needs a due date", async () => {
      type("Amount due (₹)", "15000");
      await press("Add payment");

      expect(screen.getByRole("alert")).toHaveTextContent("Due date is required.");
      expect(api.requests).toEqual([]);
    });
  });

  describe("policy", () => {
    it("can be added without a premium", async () => {
      render(<PolicyForm client={client} insuranceTypes={[motor]} />);
      type("Service type", motor.id);
      await press("Create policy");

      expect(api.tables.policies[1]).toMatchObject({ client_id: client.id, premium_amount: null, due_date: null });
    });

    it("refuses a premium that is not an amount", async () => {
      render(<PolicyForm client={client} insuranceTypes={[motor]} policy={policy} />);
      expect(screen.getByText("₹25,500.50")).toBeInTheDocument();

      type("Premium (₹)", "25.500");
      await press("Save changes");

      expect(screen.getByRole("alert")).toHaveTextContent(AMOUNT_HELP);
      expect(api.requests).toEqual([]);
    });

    it("saves changes to an existing policy", async () => {
      render(<PolicyForm client={client} insuranceTypes={[motor]} policy={policy} />);
      type("Premium (₹)", "30,000");
      await press("Save changes");

      expect(api.tables.policies[0]).toMatchObject({ id: policy.id, premium_amount: 30000, due_date: "2027-03-04" });
    });

    it("leaves a missing frequency missing", async () => {
      api.tables.policies[0].frequency = null;
      render(<PolicyForm client={client} insuranceTypes={[motor]} policy={{ ...policy, frequency: null }} />);
      type("Policy number", "POL-2");
      await press("Save changes");

      expect(api.tables.policies).toMatchObject([{ policy_number: "POL-2", frequency: null }]);
    });

    it("leads to adding a service type when there are none", () => {
      render(<PolicyForm client={client} insuranceTypes={[]} />);
      expect(screen.getByRole("link", { name: "Add a service type" })).toHaveAttribute("href", "/insurance-types/new");
    });
  });

  describe.each([
    ["client", "clients", <ClientForm key="c" />, "Create client", { Name: "Asha", Phone: "98765 43210" }, "Name"],
    ["service type", "insurance_types", <InsuranceTypeForm key="t" />, "Create service type", { Name: "Motor" }, "Name"],
    [
      "policy",
      "policies",
      <PolicyForm key="p" client={client} insuranceTypes={[motor]} />,
      "Create policy",
      { "Service type": motor.id, "Premium (₹)": "1,500.50", "Start date": "2027-01-15" },
      "Policy number"
    ],
    [
      "payment",
      "payments",
      <PaymentForm key="y" policy={policy} />,
      "Add payment",
      { "Amount due (₹)": "15,000", "Due date": "2027-01-15" },
      "Amount due (₹)"
    ]
  ])("a new %s that was saved without an answer", (_name, table, form, button, entries, changed) => {
    beforeEach(async () => {
      api.tables[table] = [];
      render(form);
      for (const [label, text] of Object.entries(entries)) type(label, text);
      api.losesAnswers = true;
      await press(button);
      expect(await screen.findByRole("alert")).toHaveTextContent("Could not reach the server.");
      expect(push).not.toHaveBeenCalled();
      api.losesAnswers = false;
    });

    it("is there once when the button is pressed again", async () => {
      await press(button);
      expect(api.tables[table]).toHaveLength(1);
      expect(push).toHaveBeenCalledTimes(1);
    });

    it("is not said to have changes that were typed afterwards", async () => {
      const [before] = structuredClone(api.tables[table]);
      type(changed, "777");
      await press(button);
      expect(screen.getByRole("alert")).toHaveTextContent("This was already saved when you pressed the button before");
      expect(api.tables[table]).toEqual([before]);
      expect(push).not.toHaveBeenCalled();
    });
  });

  it.each([
    ["client", <ClientForm key="c" client={client} />, "Notes"],
    ["service type", <InsuranceTypeForm key="t" type={motor} />, "Name"],
    ["policy", <PolicyForm key="p" client={client} insuranceTypes={[motor]} policy={policy} />, "Policy number"]
  ])("says why a %s was not saved and lets the agent try again", async (_name, form, field) => {
    const button = "Save changes";
    api.failure = { status: 403, body: '{"code":"42501","message":"permission denied for table"}' };
    render(form);
    type(field, "Other");
    await press(button);

    expect(await screen.findByRole("alert")).toHaveTextContent("You do not have access to this record.");
    expect(screen.getByRole("button", { name: button })).toBeEnabled();
    expect(push).not.toHaveBeenCalled();
  });

  it("keeps what another device has changed about a client, and loads it on request", async () => {
    api.tables.clients = [{ ...client }];
    render(<ClientForm client={client} />);
    type("Name", "Asha Rao");
    type("Email", "asha@example.test");
    Object.assign(api.tables.clients[0], { name: "Asha Devi", notes: "Prefers calls" });
    await press("Save changes");
    expect(await screen.findByRole("alert")).toHaveTextContent("Nothing was saved, and what you typed is still here. It says now: Client name: Asha Devi, Notes: Prefers calls.");
    expect(screen.getByLabelText("Name")).toHaveValue("Asha Rao");
    expect(api.tables.clients[0]).not.toHaveProperty("email");

    await press("Load the changes");
    expect(screen.getByLabelText("Name")).toHaveValue("Asha Devi");
    expect(screen.getByLabelText("Notes")).toHaveValue("Prefers calls");
    expect(screen.getByLabelText("Email")).toHaveValue("asha@example.test");
    await press("Save changes");
    await waitFor(() => expect(push).toHaveBeenCalled());
    expect(api.tables.clients[0]).toMatchObject({ name: "Asha Devi", notes: "Prefers calls", email: "asha@example.test" });
  });

  it("does not rename a service type that got another name in the meantime", async () => {
    api.tables.insurance_types = [{ ...motor, name: "Car" }];
    render(<InsuranceTypeForm type={motor} />);
    type("Name", "Motor vehicle");
    await press("Save changes");
    expect(await screen.findByRole("alert")).toHaveTextContent("Name: Car");
    expect(api.tables.insurance_types[0].name).toBe("Car");
  });
});
