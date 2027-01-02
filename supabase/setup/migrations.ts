import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const FOLDER = join(import.meta.dirname, "../migrations");

export const readSql = (path: string) => readFileSync(join(import.meta.dirname, "..", path), "utf8");

const table = (name: string) => `to_regclass('public.${name}') is not null`;
const column = (of: string, name: string) =>
  `exists (select 1 from pg_attribute where attrelid = to_regclass('public.${of}') and attname = '${name}' and not attisdropped)`;
const rule = (of: string, name: string) => `exists (select 1 from pg_constraint where conrelid = to_regclass('public.${of}') and conname = '${name}')`;

/**
 * What only a finished run of each file leaves behind. The database itself says which files have run, so this is
 * right as well when somebody pasted them by hand, and there is no list that could be wrong.
 */
const SIGNS: Record<string, string> = {
  "001": table("clients"),
  "002": column("clients", "owner_id"),
  "003": rule("payments", "payments_paid_has_amount_and_date"),
  "004": table("message_permissions"),
  "005": table("payment_history"),
  "006": column("clients", "import_id"),
  "007": column("policies", "auto_instalments"),
  "008": column("insurance_types", "category"),
  "009": column("clients", "search_text"),
  "010": table("commission_received"),
  "011": column("clients", "family_id"),
  "012": table("policy_files"),
  "013": "obj_description(to_regprocedure('public.ensure_instalments()')) is not null",
  "014": rule("imports", "imports_layouts_is_list"),
  "015": "to_regprocedure('public.forget_device(text, uuid)') is not null",
  "016": column("clients", "customer_id"),
  "017": column("policies", "billing_mode"),
  "018": column("channel_connections", "automatic_reminders")
};

export type Migration = { number: string; title: string; sql: string };

/** Every migration, in the order of their numbers. */
export const MIGRATIONS: Migration[] = readdirSync(FOLDER)
  .filter((name) => /^\d{3}_.*\.sql$/.test(name))
  .sort()
  .map((name) => {
    const sql = readFileSync(join(FOLDER, name), "utf8");
    return { number: name.slice(0, 3), title: /^-- PolicyDesk: (.+)$/m.exec(sql)?.[1] ?? name.slice(4, -4).replaceAll("_", " "), sql };
  });

/** Every table that PolicyDesk makes. */
export const OWN_TABLES = new Set(MIGRATIONS.flatMap(({ sql }) => [...sql.matchAll(/create table if not exists (?:public\.)?(\w+)/gi)].map((found) => found[1])));

/** One row, with a column for each file that says whether it has run. */
export const WHICH_HAVE_RUN = `select ${MIGRATIONS.map(({ number }) => {
  if (!SIGNS[number]) throw new Error(`Say in SIGNS what only migration ${number} leaves behind.`);
  return `(${SIGNS[number]}) as "${number}"`;
}).join(", ")}`;

const withoutTransaction = (sql: string) => sql.replace(/^(begin|commit);[ \t]*$/gim, "");

/** Everything the file does, or nothing of it. */
export const asOne = (sql: string) => `begin;\n${withoutTransaction(sql)}\ncommit;\n`;

/** All files in one, for the SQL Editor. The access check comes last, so its result is what the editor shows. */
export function oneFile(): string {
  return `-- PolicyDesk: the whole database in one file. Made from supabase/migrations by "npm run one-file", so change those.
--
-- Paste all of it into Supabase > SQL Editor and press Run. Either everything is saved or nothing.
-- It brings an older PolicyDesk up to date as well, keeps its records, and does no harm when it runs again.
-- The table it shows at the end must say PROTECTED in every line, and SEALED for channel_secrets.
--
-- If there are records already and several accounts, add this line above everything else, with the right email:
--
--   set policydesk.owner_email = 'agent@example.com';

begin;

${MIGRATIONS.map(({ number, title, sql }) => `-- ==================== ${number}: ${title} ====================\n${withoutTransaction(sql).trim()}\n`).join("\n")}
commit;

-- ==================== Who can reach what now? ====================
${readSql("check-access.sql").trim()}
`;
}
