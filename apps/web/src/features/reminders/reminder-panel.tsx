"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Pager } from "@/components/pager";
import { OwnMessageButton } from "@/features/messages/own-message-button";
import { PermissionForm } from "@/features/messages/permission-form";
import { listPayments } from "@policydesk/shared/own-message";
import type { LeftOutClient, Reminder } from "@/lib/reminders/reminder-rules";
import type { ReminderRun } from "@/lib/reminders/send-reminders";

/** One page of a list. */
export type Part<Row> = { rows: Row[]; total: number; page: number; lastPage: number };

type ReminderPanelProps = {
  due: Part<Omit<Reminder, "payments">>;
  needPermission: Part<LeftOutClient>;
  others: Part<LeftOutClient>;
  /** Why the lists above could not be loaded. */
  loadError?: string;
  /** Whether the agent has connected a WhatsApp Business number. */
  isConnected: boolean;
  /** What is wrong with that number. */
  problem: string | null;
};

// The server carries on when its answer gets lost on the way back.
const NO_ANSWER = "Some reminders may have gone out. You can send again: nobody gets a second message.";

export function ReminderPanel({ due, needPermission, others, loadError, isConnected, problem }: ReminderPanelProps) {
  const router = useRouter();
  const [isSending, setIsSending] = useState(false);
  const [isReloading, startReload] = useTransition();
  const [run, setRun] = useState<ReminderRun | null>(null);
  const [sendError, setSendError] = useState<string | null>(null);

  const hasNobody = due.total + needPermission.total + others.total === 0;
  // The other lists stay where they are.
  const hrefOf = (list: "ready" | "permission" | "other") => (page: number) =>
    `/reminders?${new URLSearchParams({
      ready: `${due.page}`, permission: `${needPermission.page}`, other: `${others.page}`, [list]: `${page}`
    })}`;

  function reload() {
    startReload(() => router.refresh());
  }

  async function handleSend() {
    setIsSending(true);
    setRun(null);
    setSendError(null);
    try {
      const response = await fetch("/api/reminders/send", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ clientIds: due.rows.map((reminder) => reminder.clientId) })
      });
      const body = await response.json().catch(() => null);
      if (response.ok && body) {
        setRun(body);
        reload();
      } else {
        setSendError(body?.error ?? `The server did not answer. ${NO_ANSWER}`);
      }
    } catch {
      setSendError(`The connection was lost. ${NO_ANSWER}`);
    } finally {
      setIsSending(false);
    }
  }

  return (
    <section className="reminder-card" aria-labelledby="reminder-heading">
      <div className="page-header">
        <h1 id="reminder-heading">Payment reminders</h1>
        <p>
          One WhatsApp message per client with a payment that is overdue or due in the next 10 days.
          Clients reminded in the last 3 days are left out.
        </p>
      </div>

      {loadError && (
        <>
          <p className="reminder-error" role="alert">
            Could not work out who needs a reminder. {loadError}
          </p>
          <button type="button" className="button button-secondary" onClick={reload} disabled={isReloading}>
            {isReloading ? "Trying again..." : "Try again"}
          </button>
        </>
      )}

      {problem && (
        <p className="reminder-error" role="alert">
          {problem} <Link href="/settings">Open Settings</Link>
        </p>
      )}

      {!loadError && hasNobody && <p>Nobody needs a reminder right now.</p>}

      {due.total > 0 && (
        <>
          <div className="group-heading">
            <h2>Ready to send</h2>
            <i>{due.total.toLocaleString("en-IN")}</i>
            {isConnected && (
              <button type="button" className="button" onClick={handleSend} disabled={isSending || isReloading}>
                {isSending ? "Sending..." : `Send ${count(due.rows.length, "reminder")}`}
              </button>
            )}
          </div>
          {isConnected && due.lastPage > 1 && <p>Sends to the {due.rows.length} clients on this page.</p>}
          {!isConnected && (
            <p>
              To send them all at once, <Link href="/settings">connect a WhatsApp Business number</Link>. Until then, message
              each client from your own WhatsApp.
            </p>
          )}
        </>
      )}

      <div className="reminder-result" role="status">
        {sendError && <p className="reminder-error">{sendError}</p>}
        {run && <RunResult run={run} />}
      </div>

      {due.total > 0 && (
        <>
          <ul className="reminder-list">
            {due.rows.map(({ clientId, clientName, phone, text, mentions }) => (
              <li key={clientId}>
                <p><Link href={`/clients/${clientId}`}>{clientName}</Link> <i>{phone}</i></p>
                <p>{text}</p>
                <OwnMessageButton client={{ id: clientId, name: clientName, phone }} payments={mentions} isShort />
              </li>
            ))}
          </ul>
          <Pager {...due} hrefOf={hrefOf("ready")} label="Pages of Ready to send" />
        </>
      )}

      {needPermission.total > 0 && (
        <>
          <div className="group-heading">
            <h2>Permission not recorded</h2>
            <i>{needPermission.total.toLocaleString("en-IN")}</i>
          </div>
          <p>These clients are due a reminder. WhatsApp requires that they agreed to it first.</p>
          <ul className="reminder-list">
            {needPermission.rows.map(({ clientId, clientName, needsPermission }) => (
              <li key={clientId}>
                <p><Link href={`/clients/${clientId}`}>{clientName}</Link> <i>{needsPermission!.phone}</i></p>
                <p>{listPayments(needsPermission!.mentions)}</p>
                <OwnMessageButton
                  client={{ id: clientId, name: clientName, phone: needsPermission!.phone }}
                  payments={needsPermission!.mentions}
                  isShort
                />
              </li>
            ))}
          </ul>
          <details className="fold">
            <summary>{needPermission.lastPage > 1 ? "All clients on this page have agreed" : "All of them have agreed"}</summary>
            <PermissionForm
              clientIds={needPermission.rows.map(({ clientId }) => clientId)}
              label={`Record permission for ${count(needPermission.rows.length, "client")}`}
            />
          </details>
          <Pager {...needPermission} hrefOf={hrefOf("permission")} label="Pages of Permission not recorded" />
        </>
      )}

      {others.total > 0 && (
        <>
          <div className="group-heading">
            <h2>Cannot be messaged</h2>
            <i>{others.total.toLocaleString("en-IN")}</i>
          </div>
          <ul className="reminder-list">
            {others.rows.map(({ clientId, clientName, reason }) => (
              <li key={clientId}>
                <p><Link href={`/clients/${clientId}`}>{clientName}</Link></p>
                <p>{reason}</p>
              </li>
            ))}
          </ul>
          <Pager {...others} hrefOf={hrefOf("other")} label="Pages of Cannot be messaged" />
        </>
      )}
    </section>
  );
}

function RunResult({ run: { sent, failed, skipped } }: { run: ReminderRun }) {
  return (
    <>
      {sent > 0 && <p>Sent {count(sent, "reminder")}.</p>}
      {sent === 0 && failed.length === 0 && <p>Nothing was sent.</p>}
      {skipped > 0 && (
        <p>{count(skipped, "client")} skipped: no longer due a reminder, or already sent one.</p>
      )}
      {failed.length > 0 && (
        <>
          <p className="reminder-error">{count(failed.length, "reminder")} could not be sent:</p>
          <ul className="reminder-list">
            {failed.map(({ clientName, reason }, i) => (
              <li key={i}>
                <strong>{clientName}</strong>
                <br />
                {reason}
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}

function count(number: number, noun: string) {
  return `${number} ${noun}${number === 1 ? "" : "s"}`;
}
