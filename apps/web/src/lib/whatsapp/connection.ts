import type { SupabaseClient } from "@supabase/supabase-js";
import type { Failure } from "./graph";
import { decrypt, hasServerSecret, SECRET_KEY_HELP, serverKey } from "./secrets";

export type Connection = {
  id: string;
  external_id: string;
  account_id: string;
  webhook_id: string;
  display_name: string | null;
  display_address: string | null;
  quality: string | null;
  checked_at: string | null;
  webhook_confirmed_at: string | null;
  last_event_at: string | null;
  problem: string | null;
  problem_at: string | null;
  automatic_reminders?: boolean;
};

/** What is needed to talk to Meta. Stays on the server. */
export type Access = { connection: Connection; accessToken: string };

export const NOT_CONNECTED = "No WhatsApp Business number is connected. Connect one in Settings.";

export const KEY_CHANGED =
  "The saved access token and app secret cannot be read any more, because the server's secret key has changed. " +
  "No WhatsApp messages arrive or go out until you enter both again in Settings.";

export async function fetchConnection(supabase: SupabaseClient): Promise<Connection | null> {
  const { data, error } = await supabase
    .from("channel_connections")
    .select(
      "id, external_id, account_id, webhook_id, display_name, display_address, quality, checked_at, " +
        "webhook_confirmed_at, last_event_at, problem, problem_at, automatic_reminders"
    )
    .eq("channel", "whatsapp")
    .maybeSingle();
  if (error) throw error;
  return data as unknown as Connection | null;
}

/** The secrets of a connection. Null when there is none with this address, or when they were saved with another server key. */
export async function openSecrets(supabase: SupabaseClient, webhookId: string) {
  if (!hasServerSecret()) throw new Error(SECRET_KEY_HELP);
  const { data, error } = await supabase
    .rpc("channel_secrets_for", { p_webhook_id: webhookId, p_server_key: serverKey(webhookId) })
    .maybeSingle();
  if (error) throw error;
  if (!data) return null;

  const stored = data as { external_id: string; access_token: string; app_secret: string };
  try {
    return {
      numberId: stored.external_id,
      accessToken: decrypt(stored.access_token, "token", webhookId),
      appSecret: decrypt(stored.app_secret, "secret", webhookId)
    };
  } catch {
    return null;
  }
}

/** The connection as the agent should see it. A changed server key is the first thing to know: nothing works then. */
export async function fetchCheckedConnection(supabase: SupabaseClient) {
  const connection = await fetchConnection(supabase);
  if (!connection) return null;
  const problem = !hasServerSecret()
    ? SECRET_KEY_HELP
    : (await openSecrets(supabase, connection.webhook_id)) ? null : KEY_CHANGED;
  return problem ? { ...connection, problem, problem_at: null, isUnreadable: true } : { ...connection, isUnreadable: false };
}

export async function openConnection(supabase: SupabaseClient): Promise<Access | null> {
  const connection = await fetchConnection(supabase);
  if (!connection) return null;
  const secrets = await openSecrets(supabase, connection.webhook_id);
  if (!secrets) throw new Error(KEY_CHANGED);
  return { connection, accessToken: secrets.accessToken };
}

/** Shows a refused token or a missing template in Settings, until something works again. */
export async function noteProblem(supabase: SupabaseClient, { connection }: Access, problem: string | null) {
  if (problem === connection.problem) return;
  // Only a delivery with a right signature shows that the app secret works.
  if (!problem && connection.problem?.includes("app secret")) return;
  await supabase
    .from("channel_connections")
    .update({ problem, problem_at: problem && new Date().toISOString() })
    .eq("id", connection.id);
  connection.problem = problem;
}

export async function noteFailure(supabase: SupabaseClient, access: Access, failure: Failure) {
  if (failure.isTokenProblem) await noteProblem(supabase, access, failure.reason);
}
