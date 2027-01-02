import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { ListSearch } from "@/components/list-search";
import { addressOf, oneText } from "@/lib/list-page";
import { Loading } from "@/components/loading";
import { PaymentResults } from "@/features/payments/payment-results";
import { PaymentView } from "@/features/payments/payment.types";
import { pageNumber } from "@/lib/page-number";

const VIEWS: { view: PaymentView; label: string }[] = [
  { view: "unpaid", label: "Unpaid" },
  { view: "overdue", label: "Overdue" },
  { view: "paid", label: "Paid" }
];

export const metadata: Metadata = { title: "Payments" };

export default async function PaymentsPage({
  searchParams
}: {
  searchParams: Promise<{ q?: string | string[]; view?: string | string[]; page?: string | string[] }>;
}) {
  const params = await searchParams;
  const { view } = VIEWS.find((v) => v.view === params.view) ?? VIEWS[0];
  const query = oneText(params.q);
  const page = pageNumber(params.page);

  return (
    <div>
      <div className="page-header">
        <h1>Payments</h1>
      </div>

      <nav className="view-tabs" aria-label="Payment views">
        {VIEWS.map((v) => (
          <Link key={v.view} href={addressOf("/payments", { view: v.view, q: query })} aria-current={v.view === view ? "page" : undefined}>
            {v.label}
          </Link>
        ))}
      </nav>

      <div className="list-toolbar"><ListSearch label="Search customer ID, name, company or service" /></div>
      {/* With a new key, another view or page shows "Loading..." instead of leaving the old rows on screen. */}
      <Suspense key={`${view} ${page} ${query}`} fallback={<Loading />}>
        <PaymentResults query={query} view={view} page={page} />
      </Suspense>
    </div>
  );
}
