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
