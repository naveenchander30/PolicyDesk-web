import { createVisitorSupabaseClient } from "@/lib/supabase/visitor";
import { sendScheduledReminders } from "@/lib/reminders/scheduled";
import { hasServerSecret } from "@/lib/whatsapp/secrets";
import { tellAboutPayments } from "./notify";

const EVERY_MS = 10 * 60 * 1000;

/** From 9 in the morning until 8 in the evening in India. */
export function isDaytime(now: Date): boolean {
  const hour = new Date(now.getTime() + 5.5 * 60 * 60 * 1000).getUTCHours();
  return hour >= 9 && hour < 20;
}

/** Looks every ten minutes. The database says who was told today already, so a restart repeats nothing. */
export function startMorningNotices() {
  if (!hasServerSecret()) return;
  let running = false;
  const look = async () => {
    if (running || !isDaytime(new Date())) return;
    running = true;
    try {
      await sendScheduledReminders(createVisitorSupabaseClient());
    } catch (error) {
      console.error("Could not check automatic reminders:", (error as { code?: string }).code ?? "");
    } finally {
      running = false;
    }
    try {
      await tellAboutPayments(createVisitorSupabaseClient());
    } catch (error) {
      console.error("Nobody was told about payments:", (error as { code?: string }).code ?? "");
    }
  };
  setInterval(look, EVERY_MS).unref();
}
