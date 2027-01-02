import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MIGRATIONS as FILES, oneFile, WHICH_HAVE_RUN } from "../setup/migrations";
import { readOptions } from "../setup/options";
import { RECOVERY_MAIL } from "../setup/recovery-mail";
import { type Options, setUp } from "../setup/setup";
import { connect } from "../setup/supabase";
import { PUBLIC_KEY, REF, startManagementApi, TOKEN } from "./management-api";
import { MIGRATIONS, readFile, type Row, startPostgres } from "./project";

// Each test sets up a whole database, which takes a while on a busy computer.
vi.setConfig({ testTimeout: 90_000, hookTimeout: 90_000 });

let project: Awaited<ReturnType<typeof startPostgres>>;
let api: Awaited<ReturnType<typeof startManagementApi>>;
let folder: string;
let said: string;

const editor = async (query: string) => (await project.runInSqlEditor(query)).at(-1)?.rows as Row[] ?? [];
const one = async (query: string) => Object.values((await project.db.query<Row>(query)).rows[0])[0];
const file = (path: string) => readFileSync(join(folder, path), "utf8");

/** Runs the setup with a person who answers every question by the first pattern that fits it. */
async function run(answers: [question: RegExp, answer: string][] = [], options: Partial<Options> = {}) {
  said = "";
  const open = [...answers];
  const answer = async (question: string) => {
    const i = open.findIndex(([pattern]) => pattern.test(question));
    if (i === -1) throw new Error(`Nobody answers "${question}"\n${said}`);
    const [[, text]] = open.splice(i, 1);
    said += `${question}\n`;
    return text;
  };
  const isRight = await setUp({
    terminal: { say: (text = "") => void (said += `${text}\n`), ask: answer, askHidden: answer },
    connect: (token) => connect(token, { api: api.url, projectUrl: () => api.url }, async () => {}),
    token: TOKEN, folder, pause: async () => {}, ...options
  });
  expect(open, `questions that were not asked\n${said}`).toEqual([]);
  return isRight;
}
const ACCOUNT: [RegExp, string][] = [[/Email/, "asha@example.test"], [/Password/, "a-good-password"], [/same password again/, "a-good-password"]];
const TYPES: [RegExp, string] = [/usual insurance types/, ""];

/** Only the first files, as somebody pasted them long ago, with a small client book of nobody in particular. */
async function oldDatabase(files: number) {
  await project.createAccount("asha@example.test");
  for (const sql of MIGRATIONS.slice(0, files)) await project.runInSqlEditor(sql);
  const owner = files > 1 ? ", owner_id" : "";
  const id = files > 1 ? ", (select id from auth.users)" : "";
  await project.db.exec(`
    insert into insurance_types (name${owner}) select 'Motor'${id};
    insert into clients (name, phone${owner}) select 'Client ''' || i || '''', '+91 00000 0000' || i${id} from generate_series(1, 5) i;
    insert into policies (client_id, insurance_type_id, policy_number, premium_amount, frequency, status${owner})
      select c.id, t.id, 'P-1', 1200.5, 'yearly', 'active'${id} from clients c, insurance_types t;
    insert into payments (policy_id, amount_due, due_date${owner}) select p.id, 1200.5, '2026-12-01'${id} from policies p`);
}

beforeAll(async () => {
  project = await startPostgres();
  api = await startManagementApi({ editor, createAccount: project.createAccount });
});
afterAll(async () => {
  await api.stop();
  await project.db.close();
});

beforeEach(async () => {
  folder = mkdtempSync(join(tmpdir(), "policydesk-setup-"));
  for (const path of ["apps/web", "apps/phone"]) mkdirSync(join(folder, path), { recursive: true });
  await api.stop();
  api = await startManagementApi({ editor, createAccount: project.createAccount });
  // An empty project: createProject() already runs the first file.
  await project.createProject({ open: true });
  await project.db.exec("drop schema public cascade; create schema public authorization project_admin; grant usage on schema public to anon, authenticated, project_admin");
  await project.addStorage();
  return () => rmSync(folder, { recursive: true });
});

describe("the setup", () => {
  it("makes a project and everything in it after four answers and a yes", async () => {
    api.projects = [];
    expect(await run([[/Paste/, TOKEN], [/Make it/, ""], ...ACCOUNT, TYPES], { token: undefined })).toBe(true);

    expect(api.created).toMatchObject({ name: "PolicyDesk", organization_slug: "my-org", region_selection: { type: "specific", code: "ap-south-1" } });
    expect(said).toContain("It costs nothing.");
    expect(Object.values((await project.db.query<Row>(WHICH_HAVE_RUN)).rows[0])).toEqual(FILES.map(() => true));
    expect(api.signIn).toMatchObject({ disable_signup: true, password_min_length: 10, uri_allow_list: "http://localhost:3000/api/auth/callback" });
    // Nobody else can be the first account.
    expect(api.asked.indexOf(`PATCH /v1/projects/${REF}/config/auth`)).toBeLessThan(api.asked.indexOf("POST /auth/v1/admin/users"));
    expect(await one("select string_agg(name || '=' || category, ',' order by name) from insurance_types")).toBe("Health=health,Life=life,Motor=motor,Two-wheeler=motor");

    expect(file("apps/web/.env.local")).toMatch(new RegExp(`^NEXT_PUBLIC_SUPABASE_URL=${api.url}\nNEXT_PUBLIC_SUPABASE_ANON_KEY=${PUBLIC_KEY}\nPOLICYDESK_SECRET_KEY=[\\w+/]{43}=\n$`));
    expect(file("apps/phone/.env.local")).toBe(`EXPO_PUBLIC_SUPABASE_URL=${api.url}\nEXPO_PUBLIC_SUPABASE_ANON_KEY=${PUBLIC_KEY}\n`);
    if (process.platform !== "win32") expect(statSync(join(folder, "apps/web/.env.local")).mode & 0o077).toBe(0);
  });

  it("never shows or saves the token, the password or the secret key", async () => {
    await run([[/Paste/, TOKEN], ...ACCOUNT, TYPES], { token: undefined });
    const saved = readdirSync(folder, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile()).map((entry) => readFileSync(join(entry.parentPath, entry.name), "utf8")).join("\n");
    for (const secret of [TOKEN, "a-good-password", "sb_secret"]) {
      expect(said).not.toContain(secret);
      expect(saved).not.toContain(secret);
    }
  });

  it("asks nothing and changes nothing the second time", async () => {
    await run([...ACCOUNT, TYPES]);
    const settings = file("apps/web/.env.local");
    api.asked.length = api.queries.length = 0;
    expect(await run()).toBe(true);
    expect(said).toContain("The tables are complete.");
    expect(said).toContain("apps/web/.env.local is right.");
    expect(file("apps/web/.env.local")).toBe(settings);
    expect(api.queries.filter((query) => /create table|insert into/i.test(query) && query.startsWith("begin"))).toEqual([]);
    // Free projects refuse the text of the mail each time, and nothing else is sent.
    expect(api.asked.filter((request) => !request.startsWith("GET") && !request.endsWith("/query"))).toEqual([`PATCH /v1/projects/${REF}/config/auth`]);
  });

  it("keeps a stricter rule for passwords", async () => {
    api.signIn.password_min_length = 14;
    await run([...ACCOUNT, TYPES]);
    expect(api.signIn.password_min_length).toBe(14);
  });

  it("changes nothing with --check and says what is wrong in words", async () => {
    expect(await run([], { isCheck: true })).toBe(false);
    for (const problem of ["Anybody can make an account", "There is no account to sign in with", "The database has no PolicyDesk tables yet", "apps/web/.env.local is missing"]) {
      expect(said).toContain(problem);
    }
    expect(api.asked.some((request) => /^(PATCH|POST)/.test(request) && !request.endsWith("/query"))).toBe(false);
    expect(await one("select count(*)::int from pg_tables where schemaname = 'public'")).toBe(0);
    expect(readdirSync(join(folder, "apps/web"))).toEqual([]);

    await run([...ACCOUNT, TYPES]);
    expect(await run([], { isCheck: true })).toBe(true);
    expect(said).toContain("Everything is right.");
    await project.db.exec("alter table clients disable row level security");
    expect(await run([], { isCheck: true })).toBe(false);
    expect(said).toContain("clients: every signed-in user can reach every row");
    expect(said).toContain(`paste all of supabase/policydesk.sql here and press Run. It keeps every record: https://supabase.com/dashboard/project/${REF}/sql/new`);
  });
});

describe("a database with records", () => {
  it("is brought from 003 to the newest file, after a copy and a yes", async () => {
    await oldDatabase(3);
    expect(await run([[/copy of all records/, ""], [/Update the database now/, ""]])).toBe(true);
    expect(said).toContain("5 clients, 5 policies, 5 payments and 1 insurance type.");
    expect(said).toContain(`${FILES.length - 3} updates are missing`);
    expect(said).toContain("The tables are complete. 5 clients, 5 policies, 5 payments and 1 insurance type.");
    expect(api.queries.some((query) => query.includes("PolicyDesk: payment records that can be trusted"))).toBe(false);
    expect(await one("select name from clients order by name limit 1")).toBe("Client '1'");
  });

  it("asks whose the records are when several accounts could own them", async () => {
    await oldDatabase(1);
    await project.createAccount("o'neil@example.test");
    expect(await run([[/Number/, "2"], [/copy of all records/, "n"], [/Update the database now/, "y"]])).toBe(true);
    expect(await one("select count(*)::int from clients c join auth.users u on u.id = c.owner_id where u.email = 'o''neil@example.test'")).toBe(5);
    expect(readdirSync(folder).filter((name) => name.includes("backup"))).toEqual([]);
  });

  it("stays as it is without the yes", async () => {
    await oldDatabase(3);
    await expect(run([[/copy of all records/, "n"], [/Update the database now/, "n"]])).rejects.toThrow("The database was not changed.");
    expect(await one("select to_regclass('public.messages') is null")).toBe(true);
  });

  it("can be copied twice in a row", async () => {
    await oldDatabase(3);
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-30T10:00:05Z") });
    try {
      const refuse: [RegExp, string][] = [[/copy of all records/, ""], [/Update the database now/, "n"]];
      await expect(run(refuse)).rejects.toThrow("The database was not changed.");
      await expect(run(refuse.slice(0, 1))).rejects.toThrow("The copy could not be saved, so the database was not changed.");
      vi.setSystemTime(new Date("2026-12-30T10:00:06Z"));
      await expect(run(refuse)).rejects.toThrow("The database was not changed.");
      expect(readdirSync(folder).filter((name) => name.includes("backup"))).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([1, 3])("can be put back from the copy that was made after file %i", async (files) => {
    await oldDatabase(files);
    await run([[/copy of all records/, ""], [/Update the database now/, ""]]);
    const name = readdirSync(folder).find((entry) => entry.startsWith("policydesk-backup-"))!;
    if (process.platform !== "win32") expect(statSync(join(folder, name)).mode & 0o077).toBe(0);
    const content = "select jsonb_agg(to_jsonb(c) order by c.name)::text || (select jsonb_agg(to_jsonb(p) order by p.id)::text from payments p) from clients c";
    const before = await one(content);
    await project.db.exec("delete from clients");
    expect(await one("select count(*)::int from payments")).toBe(0);
    await project.runInSqlEditor(file(name));
    expect(await one(content)).toBe(before);
  });
});

describe("trouble on the way", () => {
  it("explains a wrong token and a key in its place, and asks again", async () => {
    await run([[/Paste/, "sb_secret_something_else_entirely"], [/Paste/, `sbp_${"f".repeat(40)}`], [/Paste/, TOKEN], ...ACCOUNT, TYPES], { token: undefined });
    expect(said).toContain("That is a key of a project.");
    expect(said).toContain("Supabase does not accept this access token.");
  });

  it("never uses a secret key as the public one", async () => {
    api.keys = [{ name: "default", type: "publishable", api_key: "sb_secret_in_the_wrong_place" }];
    await expect(run()).rejects.toThrow("This project has no public key.");
    expect(readdirSync(join(folder, "apps/web"))).toEqual([]);
  });

  it("does not touch a project of something else", async () => {
    await project.runInSqlEditor("create table orders (id int); create table clients (id int, shop text)");
    await expect(run()).rejects.toThrow("Some have the names that PolicyDesk uses");
    await project.db.exec("drop table clients");
    await expect(run([[/beside them/, ""]])).rejects.toThrow("Nothing was changed.");
    expect(said).toContain("tables of something else: orders");
    expect(await one("select count(*)::int from pg_tables where schemaname = 'public'")).toBe(1);
    expect(api.signIn.disable_signup).toBe(false);
  });

  it("does not take a table of something else for its own", async () => {
    await project.runInSqlEditor("create table families (id int, surname text); create table imports (id int)");
    await expect(run()).rejects.toThrow("Some have the names that PolicyDesk uses");
    expect(said).toContain("tables of something else: families, imports");
    expect(api.signIn.disable_signup).toBe(false);
  });

  it("goes on after a lost answer, because the database says what was done", async () => {
    api.trouble = { on: "PolicyDesk: messages with clients", what: "lose the answer" };
    expect(await run([...ACCOUNT, TYPES])).toBe(true);
    expect(api.queries.filter((query) => query.includes("PolicyDesk: messages with clients"))).toHaveLength(1);
  });

  it("stops when the connection is gone, and goes on from there the next time", async () => {
    api.trouble = { on: "PolicyDesk: correcting mistakes", what: "never arrive" };
    await expect(run(ACCOUNT)).rejects.toThrow("The connection was lost during update 005.");
    api.isGone = false;
    expect(await run([], { isCheck: true })).toBe(false);
    api.queries.length = 0;
    expect(await run([TYPES])).toBe(true);
    expect(api.queries.some((query) => query.includes("PolicyDesk: messages with clients"))).toBe(false);
  });

  it("goes no further after a file that was refused", async () => {
    api.trouble = { on: "PolicyDesk: instalments and renewals", what: "refuse" };
    await expect(run(ACCOUNT)).rejects.toThrow(/Update 007 \(instalments and renewals\) was refused, and nothing of it was saved/);
    expect(await one("select to_regclass('public.imports') is not null and to_regclass('public.families') is null")).toBe(true);
  });

  it("explains a paused project", async () => {
    api.projects[0].status = "INACTIVE";
    await expect(run()).rejects.toThrow("Supabase has paused the project PolicyDesk");
  });

  it("asks again when an email is taken or the passwords differ", async () => {
    await run([...ACCOUNT, TYPES]);
    await run([
      [/Email/, "ravi@example.test"], [/Password/, "short"], [/Email/, "ravi@example.test"], [/Password/, "a-good-password"], [/again/, "another-password"],
      ...ACCOUNT, [/Email/, "ravi@example.test"], [/Password/, "a-good-password"], [/again/, "a-good-password"]
    ], { withAccount: true });
    expect(said).toContain("already been registered");
    expect(said).toContain("Added ravi@example.test.");
  });
});

describe("the settings", () => {
  it("shows what is different and keeps everything else", async () => {
    const old = "# mine\nNEXT_PUBLIC_SUPABASE_URL=https://other.supabase.co\nNEXT_PUBLIC_SUPABASE_ANON_KEY=old\nPOLICYDESK_SECRET_KEY=keep-me\nOTHER=1\n";
    writeFileSync(join(folder, "apps/web/.env.local"), old);
    await run([[/Number/, "1"], ...ACCOUNT, TYPES, [/Use the new ones/, "n"]]);
    expect(said).toContain("this token does not reach that project");
    expect(file("apps/web/.env.local")).toBe(old);
    await run([[/Number/, "1"], [/Use the new ones/, "y"]]);
    expect(said).toContain("now  https://other.supabase.co");
    expect(file("apps/web/.env.local")).toBe(old.replace("https://other.supabase.co", api.url).replace("=old", `=${PUBLIC_KEY}`));
  });

  it("tells Supabase the address of the web app, and sends its own mail where that is possible", async () => {
    api.signIn.smtp_host = "mail.example.test";
    api.signIn.uri_allow_list = "https://old.example.test/api/auth/callback";
    await run([...ACCOUNT, TYPES], { address: "https://policydesk.example.test/login" });
    expect(api.signIn).toMatchObject({
      site_url: "https://policydesk.example.test",
      uri_allow_list: "https://old.example.test/api/auth/callback,https://policydesk.example.test/api/auth/callback",
      mailer_templates_recovery_content: RECOVERY_MAIL
    });
    expect(file("apps/web/.env.local")).toContain("SITE_URL=https://policydesk.example.test\n");
    expect(said).toContain("https://policydesk.example.test does not answer as PolicyDesk");
    await expect(run([], { address: "policydesk.example.test" })).rejects.toThrow("is not the address of a web app");
  });
});

describe("the ways to sign in", () => {
  const CLIENT: [RegExp, string][] = [[/Client ID/, "12-ab.apps.googleusercontent.com"], [/Client secret/, "GOCSPX-very-secret"]];
  const connectGoogle = () => project.db.exec("insert into auth.identities select id, 'google' from auth.users limit 1");
  const start = async () => {
    await run([...ACCOUNT, TYPES]);
    Object.assign(api.signIn, { external_email_enabled: true, external_google_enabled: false });
  };

  it("keep the password until every account is connected with Google", async () => {
    await start();
    await run([[/Number/, "1"], [/Client ID/, "my client"], ...CLIENT], { withSignIn: true, address: "https://desk.example.test" });
    expect(api.signIn).toMatchObject({
      external_google_enabled: true, external_google_client_id: "12-ab.apps.googleusercontent.com", external_google_secret: "GOCSPX-very-secret",
      security_manual_linking_enabled: true, external_email_enabled: true, disable_signup: true
    });
    expect(String(api.signIn.uri_allow_list).split(",")).toEqual(expect.arrayContaining(["https://desk.example.test/api/auth/google/callback", "https://desk.example.test/phone/signed-in"]))
    expect(String(api.signIn.uri_allow_list)).not.toContain("policydesk:");
    expect(said).toContain(`${api.url}/auth/v1/callback`);
    expect(said).toContain("The password still works");
    expect(said).not.toContain("very-secret");

    await connectGoogle();
    await run([[/Number/, "1"]], { withSignIn: true });
    expect(api.signIn.external_email_enabled).toBe(false);
    expect(said).toContain("People sign in with Google only.");

    // Later runs leave it like that.
    await run();
    expect(api.signIn).toMatchObject({ external_email_enabled: false, external_google_enabled: true });
  });

  it("lead to the address that is known already, also when nobody names it again", async () => {
    await run([...ACCOUNT, TYPES], { address: "https://desk.example.test" });
    await run([[/Number/, "2"], ...CLIENT], { withSignIn: true });
    expect(String(api.signIn.uri_allow_list).split(",")).toEqual(expect.arrayContaining(["https://desk.example.test/api/auth/google/callback", "https://desk.example.test/phone/signed-in"]));
    expect(api.signIn.site_url).toBe("https://desk.example.test");
  });

  it("count accounts, so one agent with two Google accounts does not lock out another", async () => {
    await start();
    await project.createAccount("ravi@example.test");
    await connectGoogle();
    await connectGoogle();
    await run([[/Number/, "1"], ...CLIENT], { withSignIn: true });
    expect(api.signIn.external_email_enabled).toBe(true);
  });

  it("go back to the password", async () => {
    await start();
    Object.assign(api.signIn, { external_email_enabled: false, external_google_enabled: true });
    await run([[/Number/, "3"]], { withSignIn: true });
    expect(api.signIn).toMatchObject({ external_email_enabled: true, external_google_enabled: false });
  });
});

describe("the mail for a forgotten password", () => {
  const OWN = { smtp_host: "mail.example.test", mailer_subjects_recovery: "Mine", mailer_templates_recovery_content: "<h2>MY OWN</h2>" };

  it("keeps a text that somebody wrote, unless they say yes", async () => {
    Object.assign(api.signIn, OWN);
    await run([[/Replace it/, ""], ...ACCOUNT, TYPES]);
    expect(said).toContain("<h2>MY OWN</h2>");
    expect(api.signIn).toMatchObject(OWN);
    await run([[/Replace it/, "y"]]);
    expect(said).toContain("now has PolicyDesk's text");
    expect(api.signIn.mailer_templates_recovery_content).toBe(RECOVERY_MAIL);
  });

  it("keeps PolicyDesk's text when it was translated", async () => {
    const translated = RECOVERY_MAIL.replaceAll("Choose a new password", "Naya password chunein");
    Object.assign(api.signIn, { ...OWN, mailer_templates_recovery_content: translated });
    await run([...ACCOUNT, TYPES]);
    expect(api.signIn).toMatchObject({ mailer_subjects_recovery: "Mine", mailer_templates_recovery_content: translated });
  });
});

describe("a copy of .env.example", () => {
  const example = readFileSync(join(import.meta.dirname, "../../apps/web/.env.example"), "utf8");

  it("gets every value that is still empty, and only its owner can read it", async () => {
    const path = join(folder, "apps/web/.env.local");
    writeFileSync(path, example, { mode: 0o644 });
    await run([...ACCOUNT, TYPES]);
    expect(said).not.toContain("does not reach that project");
    expect(file("apps/web/.env.local")).toContain(`\nNEXT_PUBLIC_SUPABASE_URL=${api.url}\n`);
    expect(file("apps/web/.env.local")).toMatch(/^POLICYDESK_SECRET_KEY=[\w+/]{43}=$/m);
    if (process.platform !== "win32") expect(statSync(path).mode & 0o077).toBe(0);
  });
});

describe("the words behind the command", () => {
  const ADDRESS = "https://policydesk.example";
  it.each([
    [["--check"], {}, { isCheck: true }],
    [[], { npm_config_check: "true" }, { isCheck: true }],
    [[], { npm_config_account: "true" }, { withAccount: true }],
    [["--sign-in"], {}, { withSignIn: true }],
    [[], { npm_config_sign_in: "true" }, { withSignIn: true }],
    [["--address", ADDRESS], {}, { address: ADDRESS }],
    [[ADDRESS], { npm_config_address: "true" }, { address: ADDRESS }],
    [[], { npm_config_address: ADDRESS }, { address: ADDRESS }],
    [[], {}, {}]
  ])("%j with %j", (words, env, wanted) => {
    expect(readOptions(words, env)).toEqual({ isCheck: false, withAccount: false, withSignIn: false, address: undefined, ...wanted });
  });

  it("are refused when they are not known", () => {
    expect(() => readOptions(["--chekc"], {})).toThrow("Possible are --check");
    expect(() => readOptions(["check"], {})).toThrow('"check" is not known here.');
  });
});

describe("the files", () => {
  it("are recognised one by one, also when somebody ran them by hand", async () => {
    await project.createAccount("asha@example.test");
    for (const [i, sql] of MIGRATIONS.entries()) {
      await project.runInSqlEditor(sql);
      expect(Object.values((await project.db.query<Row>(WHICH_HAVE_RUN)).rows[0]), FILES[i].number).toEqual(FILES.map((_, n) => n <= i));
    }
  });

  it("are all in the one for the SQL Editor, which does everything or nothing and can run again", async () => {
    expect(readFile("policydesk.sql"), "Run: npm run one-file").toBe(oneFile());
    await oldDatabase(1);
    await project.createAccount("ravi@example.test");
    await expect(project.runInSqlEditor(oneFile())).rejects.toThrow("their owner is unclear");
    expect(await one("select to_regclass('public.policy_files') is null")).toBe(true);
    for (let i = 0; i < 2; i++) {
      const rows = await editor(`set policydesk.owner_email = 'asha@example.test';\n${oneFile()}`);
      expect(rows.length).toBeGreaterThan(20);
      expect(rows.filter((row) => !/PROTECTED|SEALED/.test(JSON.stringify(row)))).toEqual([]);
    }
    expect(await one("select count(*)::int from clients")).toBe(5);
  });
});
