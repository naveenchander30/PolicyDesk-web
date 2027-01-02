import { answerRenewals as answer, chooseGoogleAccount as choose, startSupabase } from "../demo/supabase";
import { startStandIn } from "../demo/whatsapp";
import { MIGRATIONS, startPostgres } from "../../../supabase/tests/project";

// The demo's stand-in for a Supabase project, with a few fixed rows.

export { createToken, PUBLIC_KEY } from "../demo/supabase";

/** The app is at this port, the stand-ins for Supabase and WhatsApp at the next two. */
export const FIRST_PORT = Number(process.env.E2E_PORT ?? 3130);
const PORT = FIRST_PORT + 1;

export const SUPABASE_URL = `http://127.0.0.1:${PORT}`;
export const WHATSAPP_URL = `http://127.0.0.1:${FIRST_PORT + 2}`;
export const AGENT = { id: "a0000000-0000-4000-8000-000000000001", email: "agent@example.test", password: "right-password" };
/** Starts without any records, and shares none with the other tests. */
export const NEW_AGENT = { id: "a0000000-0000-4000-8000-000000000002", email: "new@example.test", password: "another-password" };
export const MANUAL_AGENT = { id: "a0000000-0000-4000-8000-000000000003", email: "manual@example.test", password: "manual-password" };
const AGENTS = [AGENT, NEW_AGENT, MANUAL_AGENT];

const created_at = "2026-05-26T10:00:00+00:00";

export const CLIENT = {
  id: "c0000000-0000-4000-8000-000000000001",
  name: "Asha Venkataraghavan",
  phone: "+91 98765 43210",
  email: "asha.venkataraghavan@mail.example.test",
  notes: "Prefers a call after 6 in the evening.",
  created_at
};
export const INSURANCE_TYPE = { id: "10000000-0000-4000-8000-000000000001", name: "Two-wheeler, comprehensive", created_at };
export const POLICY = {
  id: "b0000000-0000-4000-8000-000000000001",
  client_id: CLIENT.id,
  insurance_type_id: INSURANCE_TYPE.id,
  policy_number: "OG-27-1901-1802-00012345",
  signed_on: "2026-05-26",
  expires_on: "2027-05-25",
  premium_amount: 150000,
  due_date: "2020-01-01",
  frequency: "yearly",
  status: "active",
  created_at
};
const PAYMENTS = [
  { due_date: "2020-01-01", amount_paid: 0, paid_on: null, status: "pending" },
  { due_date: "2099-01-01", amount_paid: 0, paid_on: null, status: "pending" },
  { due_date: "2019-01-01", amount_paid: 150000, paid_on: "2019-01-01", status: "paid" }
].map((payment, i) => ({
  id: `d0000000-0000-4000-8000-00000000000${i}`,
  policy_id: POLICY.id,
  amount_due: 150000,
  created_at,
  ...payment
}));

async function startDatabase() {
  const project = await startPostgres();
  await project.createProject({ open: false });
  await project.db.query("insert into auth.users (id, email) values ($1, $2)", [AGENT.id, AGENT.email]);
  for (const file of MIGRATIONS.slice(1)) await project.runInSqlEditor(file);
  await project.db.query("insert into auth.users (id, email) values ($1, $2)", [NEW_AGENT.id, NEW_AGENT.email]);

  await project.db.query("insert into auth.users (id, email) values ($1, $2)", [MANUAL_AGENT.id, MANUAL_AGENT.email]);
  const manual = project.requestsAs("authenticated", MANUAL_AGENT.id);
  await manual("insert into insurance_types (name) values ('Motor')");

  const asAgent = project.requestsAs("authenticated", AGENT.id);
  for (const [table, rows] of Object.entries({
    clients: [CLIENT], insurance_types: [INSURANCE_TYPE], policies: [POLICY], payments: PAYMENTS
  })) {
    for (const row of rows) {
      const columns = Object.keys(row).join(", ");
      await asAgent(`insert into ${table} (${columns}) select ${columns} from jsonb_populate_record(null::${table}, $1)`, [row]);
    }
  }
  return project;
}

export const answerRenewals = (answered: boolean) => answer(SUPABASE_URL, answered);

/** The account that the next visitor chooses at Google. */
export const chooseGoogleAccount = (account: string) => choose(SUPABASE_URL, account);

/** Playwright calls this before the tests, and the function it returns afterwards. */
export default async function startFakeSupabase() {
  const project = await startDatabase();
  const supabase = await startSupabase({ port: PORT, project, accounts: AGENTS });
  const whatsApp = await startStandIn(FIRST_PORT + 2, { delayMs: 200, isNew: true });
  return async () => {
    await supabase.stop();
    await whatsApp.stop();
    await project.db.close();
  };
}
