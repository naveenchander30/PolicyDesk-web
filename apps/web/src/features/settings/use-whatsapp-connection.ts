"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { askServer } from "@/lib/api";
import { errorMessage } from "@policydesk/shared/errors";
import type { ConnectionCheck } from "@/lib/whatsapp/connect";

type Work = "reminders" | "saving" | "testing" | "disconnecting";

export function useWhatsAppConnection() {
  const router = useRouter();
  const [busy, setBusy] = useState<Work | null>(null);
  const [lastWork, setLastWork] = useState<Work | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [check, setCheck] = useState<ConnectionCheck | null>(null);

  async function run(work: Work, task: () => Promise<ConnectionCheck | void>, onDone?: () => void) {
    setBusy(work);
    setLastWork(work);
    setError(null);
    setCheck(null);
    try {
      setCheck((await task()) ?? null);
      onDone?.();
    } catch (error) {
      setError(errorMessage(error));
    }
    // A failed test can have changed the state that is shown.
    router.refresh();
    setBusy(null);
  }

  return {
    busy,
    /** What the result or the error belongs to. */
    lastWork,
    error,
    check,
    save: (form: Record<string, string>, onDone: () => void) =>
      run("saving", () => askServer<ConnectionCheck>("/api/settings/whatsapp", "POST", form), onDone),
    test: () => run("testing", () => askServer<ConnectionCheck>("/api/settings/whatsapp/test", "POST")),
    reminders: (seen: string, automatic: boolean) =>
      run("reminders", () => askServer("/api/settings/whatsapp", "PATCH", { seen, automatic })),
    disconnect: (seen: string, onDone: () => void) =>
      run("disconnecting", () => askServer("/api/settings/whatsapp", "DELETE", { seen }), onDone)
  };
}
