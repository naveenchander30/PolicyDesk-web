import type { SupabaseClient } from "@supabase/supabase-js";

/** The newest migration extends an existing table. Check the column as well. */
export const NEWEST_COLUMN = "automatic_reminders";

export type DatabaseState = "ready" | "missing" | "old";

// A table does not go away again, so one good answer is enough for as long as the server runs.
let isReady = false;

/** Whether the tables are there that this version needs. Any other trouble is left to the pages, which explain it. */
export async function databaseState(supabase: SupabaseClient): Promise<DatabaseState> {
  if (isReady) return "ready";
  const isMissing = async (table: string, field = "id") => {
    const { error } = await supabase.from(table).select(field).limit(1);
    if (!error) return false;
    // The data API does not know the table, or Postgres does not.
    return ["PGRST204", "PGRST205", "42P01", "42703"].includes(error.code) ? true : null;
  };
  const isOld = await isMissing("channel_connections", NEWEST_COLUMN);
  if (isOld) return (await isMissing("clients")) ? "missing" : "old";
  isReady = isOld === false;
  return "ready";
}
