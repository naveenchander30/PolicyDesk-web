// @vitest-environment node

// The queries for instalments and renewals, with the real database and its access rules.

import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { startChatApp } from "@/test/chat-app";
import { addMissedInstalments, ensureInstalments, previewInstalments, startInstalmentsOfImport } from "./instalments";
import { closeRenewal, fetchOpenRenewals, renewalOf } from "./renewals";

vi.mock("@/lib/supabase/server", () => ({ createServerSupabaseClient: async () => app.session }));
const app = await startChatApp();
afterAll(() => app.db.close());

const TODAY = "2026-12-28";
let policy: { client_id: string; insurance_type_id: string; premium_amount: number; frequency: string; due_date: string };

beforeEach(async () => {
  await app.db.exec(`set policydesk.today = '${TODAY}'`);
  const client_id = await app.reset();
  const [type] = await app.asA("insert into insurance_types (name) values ('Motor') returning id");
  policy = { client_id, insurance_type_id: type.id as string, premium_amount: 500, frequency: "monthly", due_date: "2027-01-05" };
});

const add = async (facts: object) => {
  const { data, error } = await app.session.from("policies").insert({ ...policy, ...facts }).select().single();
  if (error) throw error;
  return data;
};

describe("instalments", () => {
  it("previews a new policy, saves it, and catches up later", async () => {
    const preview = await previewInstalments(app.session, { ...policy, auto_instalments: true });
    expect(preview).toEqual({
      added: [{ due_date: "2027-01-05", amount_due: 500 }, { due_date: "2027-02-05", amount_due: 500 }],
      removed: [], changed: [], counted: [], near: [], missed: [], next_day: "2027-03-05"
    });
    await add({ auto_instalments: true });
    expect(await ensureInstalments(app.session)).toBe(0);
    await app.db.exec("set policydesk.today = '2027-02-01'");
    expect(await ensureInstalments(app.session)).toBe(1);
  });

  it("adds what was missed during a pause only when it is asked to", async () => {
    const { id } = await add({ auto_instalments: true });
    await app.session.from("policies").update({ status: "inactive" }).eq("id", id);
    await app.db.exec("set policydesk.today = '2027-03-01'");
    const { missed, added } = await previewInstalments(app.session, { id, status: "active" });
    expect([missed.map((m) => m.due_date), added.map((a) => a.due_date)]).toEqual([["2027-01-05", "2027-02-05"], ["2027-03-05", "2027-04-05"]]);
    await app.session.from("policies").update({ status: "active" }).eq("id", id);
    expect(await app.asA("select 1 from payments")).toHaveLength(2);
    expect(await addMissedInstalments(app.session, id)).toBe(2);
    expect(await addMissedInstalments(app.session, id)).toBe(0);
    expect(await app.asA("select 1 from payments")).toHaveLength(4);
  });

  it("does not show a failure as nothing to do", async () => {
    app.database = () => Response.json({ message: "down" }, { status: 400 });
    await expect(ensureInstalments(app.session)).rejects.toMatchObject({ message: "down" });
    await expect(previewInstalments(app.session, policy)).rejects.toMatchObject({ message: "down" });
    await expect(addMissedInstalments(app.session, policy.client_id)).rejects.toMatchObject({ message: "down" });
    await expect(fetchOpenRenewals(app.session)).rejects.toMatchObject({ message: "down" });
  });

  it("starts them for imported policies whose first day is still to come, and counts the others", async () => {
    const [{ id }] = await app.asA("insert into imports (id, file_name) values (gen_random_uuid(), 'x.csv') returning id");
    await add({ import_id: id });
    await add({ import_id: id, due_date: "2026-12-27" });
    await add({ import_id: id, premium_amount: null });
    await add({});
    expect(await startInstalmentsOfImport(app.session, id as string, TODAY)).toEqual({ started: 1, left: 2 });
    expect(await app.asA("select count(*)::int as n from payments")).toEqual([{ n: 2 }]);
  });

  it("starts and creates many in parts that are short enough for a request", async () => {
    const [{ id }] = await app.asA("insert into imports (id, file_name) values (gen_random_uuid(), 'x.csv') returning id");
    await app.asA(
      `insert into policies (client_id, insurance_type_id, premium_amount, frequency, due_date, import_id)
       select $1, $2, 500, 'monthly', '2027-01-05', $3 from generate_series(1, 310)`,
      [policy.client_id, policy.insurance_type_id, id]
    );
    const requests: string[] = [];
    app.database = (request) => void requests.push(`${request.method} ${new URL(request.url).pathname}`) as undefined;
    expect(await startInstalmentsOfImport(app.session, id as string, TODAY)).toEqual({ started: 310, left: 0 });
    expect(requests.filter((request) => request.startsWith("PATCH"))).toHaveLength(4);
    await app.db.exec("set policydesk.today = '2027-02-01'");
    expect(await ensureInstalments(app.session)).toBe(310);
    expect(await ensureInstalments(app.session)).toBe(0);
  }, 30_000);
});

describe("renewals", () => {
  it("lists all of them, also when the database answers in parts", async () => {
    await app.asA(
      `insert into policies (client_id, insurance_type_id, policy_number, expires_on, status)
       select $1, $2, 'P-' || n, date '2027-01-01' + n % 20, 'active' from generate_series(1, 1005) n`,
      [policy.client_id, policy.insurance_type_id]
    );
    const all = await fetchOpenRenewals(app.session, { today: TODAY });
    expect(new Set(all.map(({ policy_id }) => policy_id)).size).toBe(1005);
    expect(all.map(({ expires_on }) => expires_on)).toEqual(all.map(({ expires_on }) => expires_on).sort());
  });

  it("lists, closes, opens again and renews", async () => {
    const old = await add({ policy_number: "M-1", expires_on: "2027-01-31", auto_instalments: true });
    await add({ policy_number: "Later", expires_on: "2027-02-12" });
    const [open, ...others] = await fetchOpenRenewals(app.session, { today: TODAY });
    expect(others).toEqual([]);
    expect(open).toMatchObject({ policy_id: old.id, client_name: "Asha", insurance_type: "Motor", expires_on: "2027-01-31" });

    expect(await closeRenewal(app.session, open, true)).toBe(true);
    expect(await fetchOpenRenewals(app.session, { today: TODAY })).toEqual([]);
    expect(await closeRenewal(app.session, open, false)).toBe(true);
    expect(await fetchOpenRenewals(app.session, { today: TODAY })).toEqual([open]);
    expect(await closeRenewal(app.session, { ...open, expires_on: "2027-01-30" }, true)).toBe(false);

    const next = renewalOf(old);
    expect(next).toMatchObject({ starts_on: "2027-02-01", due_date: "2027-02-01", expires_on: "2028-01-31", policy_number: null, renews_policy_id: old.id });
    await add(next);
    expect(await fetchOpenRenewals(app.session, { today: TODAY })).toEqual([]);
  });
});
