import { readdirSync, readFileSync } from "node:fs";
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NEWEST_COLUMN } from "@/lib/database-state.server";

let missing: string[];
let code: string;
const asked: string[] = [];
const supabase = {
  auth: { getClaims: async () => ({ data: { claims: { sub: "agent" } } }) },
  from: (table: string) => ({
    select: () => ({
      limit: async () => {
        asked.push(table);
        return { error: missing.includes(table) ? { code } : null };
      }
    })
  })
};
vi.mock("@/lib/supabase/server", () => ({ createServerSupabaseClient: async () => supabase }));
vi.mock("@/lib/messages/own-message.server", () => ({ fetchOpenQuestions: async () => [] }));
vi.mock("@/features/policies/instalments-ready.server", () => ({ instalmentsReady: async () => "ready" }));
vi.mock("@/components/app-shell", () => ({ AppShell: ({ children }: { children: React.ReactNode }) => children }));
vi.mock("next/navigation", () => ({ redirect: vi.fn(), useRouter: () => ({ refresh: vi.fn() }) }));

beforeEach(() => {
  vi.resetModules();
  [missing, code] = [[], "PGRST205"];
});
const open = async () => {
  const { default: Layout } = await import("./layout");
  render(await Layout({ children: <p>The page</p> }));
};

describe("a database that does not fit", () => {
  it("says that the tables are missing and how to make them", async () => {
    missing = ["channel_connections", "clients"];
    await open();
    expect(screen.getByRole("heading")).toHaveTextContent("The database has no tables yet");
    expect(screen.getByText("npm run setup")).toBeInTheDocument();
    expect(screen.queryByText("The page")).toBeNull();
  });

  it("says that it is older than the app, and that nothing is lost", async () => {
    [missing, code] = [["channel_connections"], "42703"];
    await open();
    expect(screen.getByRole("heading")).toHaveTextContent("older than this PolicyDesk");
    expect(screen.getByRole("alert")).toHaveTextContent("Your records are safe.");
  });

  it("asks once and then no more, and leaves other trouble to the pages", async () => {
    [missing, code] = [["channel_connections"], "57014"];
    await open();
    expect(screen.getByText("The page")).toBeInTheDocument();
    missing = [];
    await open();
    asked.length = 0;
    await open();
    expect(asked).toEqual([]);
  });

  it("checks the column added by the newest migration", () => {
    const folder = `${process.cwd()}/../../supabase/migrations`;
    const files = readdirSync(folder).sort().map((file) => readFileSync(`${folder}/${file}`, "utf8"));
    const newest = files.at(-1);
    expect(newest).toContain(`alter table public.channel_connections add column if not exists ${NEWEST_COLUMN} `);
  });
});
