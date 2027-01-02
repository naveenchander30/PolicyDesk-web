import { TEXTS } from "./texts";

const texts = TEXTS.error;

export const ALREADY_PAID = texts.alreadyPaid;

export const RENEWED_ALREADY = texts.renewedAlready;

export const SAVED_DIFFERENTLY = texts.savedDifferently;

const OFFLINE = /failed to fetch|fetch failed|load failed|networkerror|network request failed/i;

// When the server is down, whatever stands in front of it answers with a web
// page. The Supabase library passes that on as raw HTML or as the text "{}".
const SERVER_DOWN = /^\s*(<|\{\}\s*$)/;

// The data API's codes for "I cannot reach the database". Its own text says that
// it is retrying, which is not true for the request that failed.
const DATABASE_DOWN = /^PGRST00\d$/;

const ALREADY_EXISTS = "23505";

const DATABASE_MESSAGES: Record<string, string> = {
  "23503": texts.linked,
  [ALREADY_EXISTS]: texts.thereAlready,
  "23514": texts.notAllowed,
  "42501": texts.noAccess,
  PGRST301: texts.sessionEnded,
  PGRST303: texts.sessionEnded
};

/** Turns any failure into a sentence an agent can act on. */
export function errorMessage(error: unknown): string {
  const { message, code } = (error ?? {}) as { message?: unknown; code?: unknown };

  if (code === ALREADY_EXISTS && String(message).includes("idx_clients_customer_id")) {
    return "That customer ID already belongs to another client.";
  }

  // A policy can be followed by only one other.
  if (code === ALREADY_EXISTS && String(message).includes("idx_policies_renews")) {
    return texts.renewedAlready;
  }

  if (typeof code === "string" && DATABASE_MESSAGES[code]) {
    return DATABASE_MESSAGES[code];
  }

  if (typeof code === "string" && DATABASE_DOWN.test(code)) {
    return texts.notResponding;
  }

  if (typeof message !== "string" || !message) {
    return texts.unknown;
  }

  if (OFFLINE.test(message)) {
    return texts.offline;
  }

  if (SERVER_DOWN.test(message)) {
    return texts.notResponding;
  }

  return message;
}
