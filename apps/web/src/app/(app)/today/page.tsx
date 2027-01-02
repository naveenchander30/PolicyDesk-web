import type { Metadata } from "next";
import Link from "next/link";
import { Suspense, type CSSProperties } from "react";
import { formatDay } from "@policydesk/shared/dates";
import { formatRupees } from "@policydesk/shared/money";
import { getFigures } from "@/features/today/figures-queries.server";
import { Figures } from "@/features/today/figures";
import { RibbonChart } from "@/features/today/ribbon-chart";
import { TodayBoard } from "@/features/today/today-board";
import { getToday, type Today } from "@/features/today/today-queries.server";
import { RenewalLine } from "@/features/policies/renewal-line";
import { ReminderLine, ReminderLineLoading } from "@/features/reminders/reminder-line";

export const metadata: Metadata = { title: "Today" };

export default async function TodayPage() {
  const [stats, today] = await Promise.all([getFigures(), getToday()]);
  const isNew = stats.clients === 0;

  return (
    <div className="today">
      <section className="stage today-stage">
        {isNew ? <NewHeadline /> : <Headline today={today} />}
        <RibbonChart {...today.ribbon} today={today.today} />
      </section>

      {isNew ? (
        <FirstSteps />
      ) : (
        <>
          <Figures stats={stats} />
          <Suspense fallback={<ReminderLineLoading />}>
            <ReminderLine />
          </Suspense>
          <Suspense fallback={null}>
            <RenewalLine today={today.today} />
          </Suspense>
          <TodayBoard groups={today.groups} today={today.today} />
        </>
      )}
    </div>
  );
}

function Headline({ today: { groups, lateClients, weekEnd } }: { today: Today }) {
  const late = groups.find(({ key }) => key === "late");
  const week = groups.find(({ key }) => key === "week");
  const amount = late && formatRupees(late.owed);

  return (
    <div className="today-headline">
      {late ? (
        // The length lets a very large sum shrink to fit the screen.
        <h1 style={{ "--letters": amount!.length + 5 } as CSSProperties}>
          {amount} <em className="is-late">late</em>
        </h1>
      ) : (
        <h1 style={{ "--letters": 12 } as CSSProperties}>
          Nothing <em>late</em>
        </h1>
      )}
      <p>
        {late && <>from {lateClients === 1 ? "1 client" : `${lateClients.toLocaleString("en-IN")} clients`}.<br /></>}
        {week ? (
          <><b>{formatRupees(week.owed)}</b> {late ? "more " : "due "}by {formatDay(weekEnd)}.</>
        ) : (
          <>Nothing {late ? "more " : ""}is due by {formatDay(weekEnd)}.</>
        )}
      </p>
    </div>
  );
}

function NewHeadline() {
  return (
    <div className="today-headline">
      <h1 style={{ "--letters": 14 } as CSSProperties}>
        No clients <em>yet</em>
      </h1>
      <p>This line swells on the days<br />when money is due.</p>
    </div>
  );
}

function FirstSteps() {
  return (
    <div className="first-steps">
      <h2>Bring your clients from Excel</h2>
      <p>
        If you keep your clients and policies in a spreadsheet, start with that file. PolicyDesk finds the columns, shows you
        everything before it is saved, and takes it all back with one button.
      </p>
      <Link href="/import" className="button">Import your Excel file</Link>

      <h2>Or enter them by hand</h2>
      <ol>
        <li>
          <b>Name what you sell</b>
          <p>Service types such as Motor, Health or Life. Every type gets its own pattern.</p>
          <Link href="/insurance-types/new" className="button button-secondary">Add service type</Link>
        </li>
        <li>
          <b>Add a client</b>
          <p>A name and a phone number are enough.</p>
          <Link href="/clients/new" className="button button-secondary">Add client</Link>
        </li>
        <li>
          <b>Add a policy or service</b>
          <p>On the client&apos;s page, choose Add policy and select a service type. Enter an amount to create the payment automatically.</p>
        </li>
      </ol>
    </div>
  );
}
