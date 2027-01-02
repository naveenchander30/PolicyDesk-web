import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeDataApi, uuid } from "@/test/fake-data-api";
import { PolicyForm } from "./policy-form";
import { renewalOf } from "./renewals";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push, refresh: vi.fn() }) }));

const client = { id: uuid(1), name: "Asha" };
const life = { id: uuid(20), name: "Life", category: "life", created_at: "2026-01-01" };
const insurer = { id: uuid(30), name: "Bharat Life" };
const policy = {
  id: uuid(10), client_id: client.id, insurance_type_id: life.id, policy_number: "POL-1", premium_amount: 1000, due_date: "2027-01-05",
  frequency: "monthly", status: "active", auto_instalments: true, expires_on: "2027-12-31", created_at: "2026-01-01"
};
const two = [{ due_date: "2027-01-05", amount_due: 1000 }, { due_date: "2027-02-05", amount_due: 1000 }];
const nothing = { added: [], removed: [], changed: [], counted: [], near: [], missed: [], next_day: null };

let api: ReturnType<typeof fakeDataApi>;
const type = (label: string, text: string) => fireEvent.change(screen.getByLabelText(label), { target: { value: text } });
const asked = () => api.requests.filter(({ table }) => table === "preview_instalments").map(({ body }) => (body as { p_policy: object }).p_policy);

describe("PolicyForm", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date("2026-12-28T06:00:00Z"), toFake: ["Date"] });
    push.mockReset();
    api = fakeDataApi({ policies: [{ ...policy }], insurers: [insurer] });
    api.functions.preview_instalments = () => ({ ...nothing, added: two, next_day: "2027-03-05" });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("shows the payments it will create before anything is saved", async () => {
    render(<PolicyForm client={client} insuranceTypes={[life]} />);
    type("Service type", life.id);
    type("Premium (₹)", "1,000");
    expect(screen.queryByLabelText("Due date")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Frequency")).toHaveValue("yearly");
    type("Start date", "2026-12-05");
    expect(screen.getByLabelText("Expires on")).toHaveValue("2027-12-05");
    type("Frequency", "monthly");
    expect(await screen.findByText("Adds 2 payments: ₹1,000 due 5 Jan 2027 and 5 Feb 2027.")).toBeInTheDocument();
    expect(screen.getByText("The next one is due 5 Mar 2027.")).toBeInTheDocument();
    expect(asked()).toMatchObject([{ client_id: client.id, premium_amount: 1000, due_date: "2027-01-05", frequency: "monthly", auto_instalments: true }]);
    expect(api.tables.policies).toHaveLength(1);

    await userEvent.click(screen.getByRole("button", { name: "Create policy" }));
    await waitFor(() => expect(push).toHaveBeenCalledWith(`/clients/${client.id}`));
    expect(api.tables.policies[1]).toMatchObject({ auto_instalments: true, premium_amount: 1000, frequency: "monthly" });
  });

  it("shows what a change does to payments that are still to come", async () => {
    api.functions.preview_instalments = () => ({ ...nothing, changed: [{ due_date: "2027-01-05", amount_due: 1200 }], removed: [two[1]] });
    render(<PolicyForm client={client} insuranceTypes={[life]} policy={policy} />);
    type("Premium (₹)", "1200");

    expect(await screen.findByText("Changes 1 payment: ₹1,200 due 5 Jan 2027.")).toBeInTheDocument();
    expect(screen.getByText("Removes 1 payment not paid yet: ₹1,000 due 5 Feb 2027.")).toBeInTheDocument();
    expect(asked().at(-1)).toMatchObject({ id: policy.id, premium_amount: 1200 });
  });

  it("points out a payment of another amount that may be the same premium", async () => {
    api.functions.preview_instalments = () => ({ ...nothing, added: two, near: [{ due_date: "2027-01-08", amount_due: 950 }] });
    render(<PolicyForm client={client} insuranceTypes={[life]} policy={policy} />);
    expect(await screen.findByText("You also have a payment of ₹950 due 8 Jan 2027. If it is this premium, delete one of the two.")).toBeInTheDocument();
  });

  it("adds the payments of a pause only when that is wanted, and says when it did not work", async () => {
    api.functions.preview_instalments = () => ({ ...nothing, missed: two });
    const add = vi.fn();
    api.functions.add_missed_instalments = add.mockImplementationOnce(() => { throw new TypeError("Failed to fetch"); }).mockReturnValue(2);
    render(<PolicyForm client={client} insuranceTypes={[life]} policy={policy} />);

    expect(await screen.findByText("2 payments from the pause are not added: ₹1,000 due 5 Jan 2027 and 5 Feb 2027.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("checkbox", { name: "Add them as well" }));
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(await screen.findByText(/The policy is saved, but the payments from the pause were not added/)).toBeInTheDocument();
    expect(push).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(push).toHaveBeenCalled());
    expect(add).toHaveBeenLastCalledWith({ p_policy_id: policy.id });
  });

  it("shows what another start date does to commission that is noted", async () => {
    const paid = { payment_id: uuid(5), due_date: "2026-12-05", paid_on: "2026-12-05", amount_paid: 1000 };
    const ask = vi.fn(() => [
      { ...paid, before: { rate: 15, is_first_year: true, amount: 150 }, after: { rate: 7.5, is_first_year: false, amount: 75 } },
      { ...paid, before: { rate: 7.5, is_first_year: false, amount: 75 }, after: null },
      { ...paid, before: { rate: 7.5, is_first_year: true, amount: 75 }, after: { rate: 7.5, is_first_year: false, amount: 75 } }
    ]);
    api.functions.preview_commission = ask;
    render(<PolicyForm client={client} insuranceTypes={[life]} insurers={[insurer]} policy={policy} />);
    type("Start date", "2025-01-05");

    expect(
      await screen.findByText("Changes the commission of 2 paid premiums: ₹150 → ₹75 (renewal year) for ₹1,000 paid on 5 Dec 2026, and 1 more.")
    ).toBeInTheDocument();
    expect(ask).toHaveBeenCalledWith({ p_policy: { id: policy.id, starts_on: "2025-01-05", insurer_id: null, insurance_type_id: life.id } });
  });

  it("warns about payments that would be late at once", async () => {
    api.functions.preview_instalments = () => ({ ...nothing, added: [{ due_date: "2026-11-05", amount_due: 1000 }, ...two] });
    render(<PolicyForm client={client} insuranceTypes={[life]} policy={policy} />);
    expect(await screen.findByText("One of them is already overdue. If it was paid, choose a later first day.")).toBeInTheDocument();
  });

  it("still saves when the preview does not work, and says that it did not", async () => {
    api.functions.preview_instalments = () => { throw new TypeError("Failed to fetch"); };
    render(<PolicyForm client={client} insuranceTypes={[life]} policy={policy} />);
    expect(await screen.findByText(/Could not reach the server/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(push).toHaveBeenCalledWith(`/policies/${policy.id}`));
  });

  it("keeps what another device has changed, says what, and brings it into the form on request", async () => {
    render(<PolicyForm client={client} insuranceTypes={[life]} policy={policy} />);
    type("Policy number", "POL-9");
    Object.assign(api.tables.policies[0], { premium_amount: 1500, status: "inactive", vehicle_number: "KA 01" });
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(await screen.findByText(/Nothing was saved, and what you typed is still here. It says now: Premium: ₹1,500, Policy status: Inactive/)).toBeInTheDocument();
    expect(api.tables.policies[0]).toMatchObject({ policy_number: "POL-1", premium_amount: 1500, status: "inactive" });
    expect(screen.getByLabelText("Policy number")).toHaveValue("POL-9");

    await userEvent.click(screen.getByRole("button", { name: "Load the changes" }));
    expect(screen.getByLabelText("Premium (₹)")).toHaveValue("1500");
    expect(screen.getByLabelText("Policy number")).toHaveValue("POL-9");
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(push).toHaveBeenCalled());
    expect(api.tables.policies[0]).toMatchObject({ policy_number: "POL-9", premium_amount: 1500, status: "inactive", vehicle_number: "KA 01" });
  });

  it("sends only what was changed, and once when only the answer was lost", async () => {
    render(<PolicyForm client={client} insuranceTypes={[life]} policy={policy} />);
    type("Frequency", "quarterly");
    api.losesAnswers = true;
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect((await screen.findAllByText(/Could not reach the server/)).length).toBeGreaterThan(0);
    api.losesAnswers = false;
    // The database moves the first day on when it changes the frequency.
    api.tables.policies[0].due_date = "2027-02-05";
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(push).toHaveBeenCalled());
    expect(api.requests.filter(({ method }) => method === "PATCH").map(({ body }) => body)).toEqual([{ frequency: "quarterly" }]);
    expect(api.tables.policies[0].due_date).toBe("2027-02-05");
  });

  it("says in plain words that the policy was renewed already", async () => {
    render(<PolicyForm client={client} insuranceTypes={[life]} start={{ ...renewalOf(policy), policy_number: "" }} />);
    api.failure = { status: 409, body: '{"code":"23505","message":"duplicate key value violates unique constraint \\"idx_policies_renews\\""}' };
    await userEvent.click(screen.getByRole("button", { name: "Create policy" }));
    const problem = await screen.findByText(/renewed already/);
    expect(problem).not.toHaveTextContent("idx_policies_renews");
  });

  it("explains next to each field what is missing", async () => {
    render(<PolicyForm client={client} insuranceTypes={[life]} policy={policy} />);
    type("Premium (₹)", "");
    type("Days to pay late", "a month");
    type("Expires on", "2020-01-01");
    type("Start date", "2021-01-01");
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));

    for (const label of ["Premium (₹)", "Days to pay late", "Expires on"]) expect(screen.getByLabelText(label)).toBeInvalid();
    expect(screen.getByLabelText("Days to pay late")).toHaveAccessibleDescription(expect.stringContaining("Enter a number of days, like 30."));
    expect(api.requests.filter(({ method, table }) => method === "PATCH" && table === "policies")).toEqual([]);
  });

  it("shows the usual days to pay late, and saves the agent's own", async () => {
    render(<PolicyForm client={client} insuranceTypes={[life]} policy={policy} />);
    const days = screen.getByLabelText("Days to pay late");
    expect(days).toHaveAccessibleDescription(expect.stringMatching(/^Leave it empty for the usual 15 days\..*no promise of cover/));
    type("Days to pay late", "45");
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(api.tables.policies[0].grace_days).toBe(45));
  });

  it.each([["adds a new insurer on the way", "Kaveri General", 2], ["does not add an insurer twice", " bharat life ", 1]])(
    "%s", async (_name, name, count) => {
      render(<PolicyForm client={client} insuranceTypes={[life]} insurers={[insurer]} policy={policy} />);
      type("Company name", "new");
      type("New company name", name);
      await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
      await waitFor(() => expect(push).toHaveBeenCalled());
      expect(api.tables.insurers).toHaveLength(count);
      expect(api.tables.policies[0].insurer_id).toBe(api.tables.insurers[count - 1].id);
    }
  );

  it("starts a renewal the day after the old policy, and remembers which one it follows", async () => {
    render(<PolicyForm client={client} insuranceTypes={[life]} start={renewalOf(policy)} />);
    expect(screen.getByRole("heading", { name: "Renew policy" })).toBeInTheDocument();
    expect(screen.getByLabelText("Start date")).toHaveValue("2028-01-01");
    expect(screen.getByLabelText("Policy number")).toHaveValue("");
    await userEvent.click(screen.getByRole("button", { name: "Create policy" }));
    await waitFor(() => expect(api.tables.policies[1]).toMatchObject({ renews_policy_id: policy.id, starts_on: "2028-01-01" }));
  });
});
