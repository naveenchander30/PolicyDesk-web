"use client";

import { type FormEvent, useState } from "react";
import type { Connection } from "@/lib/whatsapp/connection";
import { CopyLine } from "./copy-line";
import { ConnectionState } from "./connection-state";
import { useWhatsAppConnection } from "./use-whatsapp-connection";

export type WhatsAppSettingsProps = {
  /** Without the address part that only the webhook fields below need. */
  connection: (Omit<Connection, "webhook_id"> & { /** The saved token and secret have to be entered again. */ isUnreadable: boolean }) | null;
  webhook: { address: string; verifyToken: string } | null;
  /** Why this server cannot keep a connection. */
  notPossible: string | null;
  isDemo: boolean;
};

export function WhatsAppSettings({ connection, webhook, notPossible, isDemo }: WhatsAppSettingsProps) {
  const { save, test, disconnect, reminders, busy, lastWork, error, check } = useWhatsAppConnection();
  const [isAsking, setIsAsking] = useState(false);
  // What the fields were filled with. They keep it when the page loads something newer.
  const [seen, setSeen] = useState(connection?.external_id ?? "");
  const needsSecrets = !connection || connection.isUnreadable;

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const facts = Object.fromEntries(new FormData(form)) as Record<string, string>;
    // The secrets leave the page as soon as they are saved.
    save({ ...facts, seen }, () => {
      setSeen(facts.numberId.trim());
      form.reset();
    });
  }

  if (notPossible) return <p className="notice is-late" role="alert">{notPossible}</p>;

  const result = (
    <>
      {error && <p className="field-error" role="alert">{error}</p>}
      <div role="status">
        {check && (
          <>
            <p>It works: {[check.name, check.number].filter(Boolean).join(", ")}. Quality: {qualityText(check.quality)}.</p>
            {check.warnings.map((warning) => <p key={warning}>{warning}</p>)}
          </>
        )}
      </div>
    </>
  );

  const form = (
    <form method="post" onSubmit={handleSubmit} autoComplete="off">
      <label>
        <span>Phone number ID</span>
        <input name="numberId" type="text" inputMode="numeric" defaultValue={connection?.external_id} required disabled={!!busy} />
      </label>
      <label>
        <span>WhatsApp Business account ID</span>
        <input name="accountId" type="text" inputMode="numeric" defaultValue={connection?.account_id} required disabled={!!busy} />
      </label>
      <label>
        <span>Access token</span>
        <input name="accessToken" type="password" autoComplete="off" required={needsSecrets} disabled={!!busy} aria-describedby="secrets-hint" />
      </label>
      <label>
        <span>App secret</span>
        <input name="appSecret" type="password" autoComplete="off" required={needsSecrets} disabled={!!busy} aria-describedby="secrets-hint" />
      </label>
      <p id="secrets-hint" className="field-hint">
        {needsSecrets
          ? "Both are saved encrypted and never shown again."
          : "Leave both empty to keep what is saved."}
      </p>
      <label>
        <span>PIN (only for a number that is not registered yet)</span>
        <input name="pin" type="text" inputMode="numeric" autoComplete="off" pattern="\d{6}" maxLength={6} disabled={!!busy} aria-describedby="pin-hint" />
      </label>
      <p id="pin-hint" className="field-hint">
        Choose any 6 digits and write them down. If the number already has a two-step verification PIN, enter that one.
      </p>

      {lastWork !== "testing" && lastWork !== "reminders" && result}
      <div className="form-actions">
        <button type="submit" disabled={!!busy}>{busy === "saving" ? "Checking with WhatsApp..." : connection ? "Save changes" : "Connect"}</button>
      </div>
    </form>
  );

  return (
    <>
      {isDemo && <p className="notice" role="note">Demo mode: PolicyDesk talks to a stand-in on this computer. Nothing reaches WhatsApp.</p>}

      {connection && (
        <>
          <ConnectionState connection={connection} />
          <div className="choices">
            <label>
              <input type="checkbox" checked={!!connection.automatic_reminders} disabled={!!busy}
                onChange={(event) => reminders(connection.external_id, event.target.checked)} />
              Send WhatsApp reminders 10 days before payment
            </label>
            <p className="field-hint">Only for clients who agreed. Uses the remaining balance. For tickets, visas and passports, the approved template must use general payment wording.</p>
            {lastWork === "reminders" && result}
          </div>
          {lastWork === "testing" && result}
          <div className="form-actions">
            <button type="button" onClick={test} disabled={!!busy}>{busy === "testing" ? "Testing..." : "Test connection"}</button>
          </div>
        </>
      )}

      {connection && webhook && (
        // Of use once. After Meta has checked the address it only gets in the way.
        <details className="fold" open={!connection.webhook_confirmed_at}>
          <summary>Address for Meta</summary>
          <p>Copy both into Meta&apos;s dashboard: Use cases, Customize, Step 2. Production setup, Configure Webhooks.</p>
          <dl className="detail-list">
            <CopyLine label="Callback URL" text={webhook.address} />
            <CopyLine label="Verify token" text={webhook.verifyToken} />
          </dl>
          {!isDemo && !webhook.address.startsWith("https://") && (
            <p role="note">Meta can only reach a public address that starts with https://. This one works on this computer only.</p>
          )}
        </details>
      )}

      {connection ? (
        <details className="fold" open={connection.isUnreadable}>
          <summary>Change or disconnect</summary>
          {form}
          <div className="confirm" role="group" aria-label="Disconnect">
            {isAsking ? (
              <>
                <p>PolicyDesk forgets the access token and the app secret. Your conversations stay. Remove the address in Meta&apos;s dashboard too.</p>
                <div className="form-actions">
                  <button type="button" onClick={() => disconnect(connection.external_id, () => {
                    setSeen("");
                    setIsAsking(false);
                  })} disabled={!!busy}>
                    {busy === "disconnecting" ? "Disconnecting..." : "Disconnect now"}
                  </button>
                  <button type="button" onClick={() => setIsAsking(false)} disabled={!!busy}>Cancel</button>
                </div>
              </>
            ) : (
              <button type="button" className="quiet-button" onClick={() => setIsAsking(true)}>Disconnect</button>
            )}
          </div>
        </details>
      ) : (
        <>
          <h3>Connect a number</h3>
          <p>
            Use a separate number. Once it is connected here, it stops working in the normal WhatsApp and WhatsApp Business
            apps.
          </p>
          {form}
        </>
      )}
    </>
  );
}

export function qualityText(quality: string | null): string {
  const names: Record<string, string> = { GREEN: "good", YELLOW: "medium", RED: "low" };
  return names[quality ?? ""] ?? "not rated yet";
}
