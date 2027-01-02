import { afterAll, beforeEach, expect, it } from "vitest";
import { startMessages } from "./message-project";

const { db, asA, asB, publicKey, startOver } = await startMessages({ open: true });
afterAll(() => db.close());

beforeEach(async () => {
  await startOver();
  await db.exec("set policydesk.today = '2027-01-01'");
  await asA("update clients set customer_id = 'AB-0007'");
  await asA("insert into insurance_types (name) values ('Motor')");
  await asA("insert into insurers (name) values ('Sun Cover')");
});

it("keeps customer IDs unique per agent and filters all payment pages before returning rows", async () => {
  await asB("insert into clients (name, phone, customer_id) values ('Bob', '98765 43210', 'AB-0007')");
  await expect(asA("insert into clients (name, phone, customer_id) values ('Bob', '98765 43210', 'ab-0007')"))
    .rejects.toMatchObject({ code: "23505" });
  expect(await asA("select name from search_clients('ab0007')")).toEqual([{ name: "Asha" }]);
  await asA("insert into policies (client_id, insurance_type_id, insurer_id) select c.id,t.id,i.id from clients c,insurance_types t,insurers i");
  await asA("insert into payments (policy_id, amount_due, due_date) select id, 100, '2027-01-01' from policies, generate_series(1,52)");
  const sql = "select id from search_payments($1,'unpaid')";
  for (const q of ["ASHA", "ab0007", "SunCover", "Motor"]) expect(await asA(sql, [q])).toHaveLength(52);
  const rows = await asA(sql, ["ab0007"]);
  expect(await asA("select id from search_payments('ab0007','unpaid','2027-01-01',$1)", [rows[49].id])).toEqual(rows.slice(50));
  expect(await asB(sql, ["ab0007"])).toEqual([]);
  await expect(publicKey(sql, ["ab0007"])).rejects.toMatchObject({ code: "42501" });
});

it("creates the full term, keeps the expiry payment on edits, and leaves paid and part-paid dates alone", async () => {
  const [ids] = await asA("select c.id client_id, t.id insurance_type_id from clients c, insurance_types t");
  const policy = { ...ids, premium_amount: 900, starts_on: "2027-01-31", expires_on: "2028-01-31",
    due_date: "2027-02-28", billing_mode: "expiry", frequency: "monthly", auto_instalments: true };
  const [{ preview }] = await asA("select preview_instalments($1)->'added' preview", [policy]);
  expect(preview).toHaveLength(12);
  expect(preview).toContainEqual({ due_date: "2028-01-31", amount_due: 900 });
  expect(preview).toContainEqual({ due_date: "2027-03-31", amount_due: 900 });
  expect(await asA("select id from payments")).toHaveLength(0);
  await asA(`insert into policies (client_id,insurance_type_id,premium_amount,starts_on,expires_on,due_date,billing_mode,frequency,auto_instalments)
    select c.id,t.id,900,'2027-01-31','2028-01-31','2027-02-28','expiry','monthly',true from clients c,insurance_types t`);
  await asA("update payments set amount_paid = 50 where due_date='2027-03-31'");
  await asA("update policies set premium_amount = 950");
  await asA("select ensure_instalments()");
  expect(await asA("select id from payments")).toHaveLength(12);
  expect(await asA("select amount_due::int from payments where amount_paid = 50")).toEqual([{ amount_due: 900 }]);
});

it("adds just one payment for a ticket, without an insurance renewal or commission", async () => {
  await asA(`insert into policies (client_id,insurance_type_id,insurer_id,premium_amount,due_date,billing_mode,frequency,auto_instalments)
    select id,service_type_for('Train ticket'),company_for('Sun Cover'),900,'2028-01-01','once','single',true from clients`);
  await asA("select service_type_for('Train ticket'),company_for('Sun-Cover')");
  expect(await asA("select id from insurers")).toHaveLength(1);
  expect(await asA("select id from insurance_types where name = 'Train ticket'")).toHaveLength(1);
  expect(await asA("select due_date::text from payments")).toEqual([{ due_date: "2028-01-01" }]);
  await asA("update policies set due_date = '2027-01-01'");
  await asA("update policies set due_date = '2027-01-21', premium_amount = 800");
  expect(await asA("select due_date::text, amount_due::int from payments")).toEqual([{ due_date: "2027-01-21", amount_due: 800 }]);
  await asA("update payments set amount_paid=50");
  await asA("update policies set due_date='2027-03-21'");
  await asA("select ensure_instalments()");
  expect(await asA("select amount_paid::int from payments")).toEqual([{ amount_paid: 50 }]);
  await asA("update payments set status = 'paid', paid_on='2027-01-01', amount_paid=amount_due");
  expect(await asA("select * from commission_gaps('2027-01-01','2028-01-01')")).toHaveLength(0);
  expect(await asA("select * from open_renewals('2027-01-01','2028-01-01')")).toHaveLength(0);
});

it("asks for the next premium when the dates of a paid policy move on by a year, but not when they are corrected", async () => {
  await asA(`insert into policies (client_id,insurance_type_id,premium_amount,starts_on,expires_on,due_date,billing_mode,frequency,auto_instalments)
    select c.id,t.id,900,'2026-01-02','2027-01-02','2027-01-02','expiry','yearly',true from clients c,insurance_types t`);
  await asA("update payments set status='paid', amount_paid=900, paid_on='2027-01-01'");
  const days = async () => (await asA("select due_date::text from payments order by due_date")).map((row) => row.due_date);
  await asA("update policies set starts_on='2026-02-20', expires_on='2027-02-20', due_date='2027-02-20'");
  expect(await days()).toEqual(["2027-01-02"]);
  await asA("update policies set starts_on='2027-01-02', expires_on='2028-01-02', due_date='2028-01-02'");
  expect(await days()).toEqual(["2027-01-02", "2028-01-02"]);
  await asA("select ensure_instalments()");
  expect(await days()).toHaveLength(2);
});
