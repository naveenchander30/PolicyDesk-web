"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { ReactNode, useCallback } from "react";
import { Brand } from "@/components/brand";
import { MoreMenu } from "@/components/more-menu";
import { useToast } from "@/components/toast-context";
import { OpenQuestions } from "@/features/messages/open-questions";
import { ChatVersion } from "@/features/messages/use-message-states";
import { useMessagePulse } from "@/features/messages/use-message-pulse";
import { stopNotificationsHere } from "@/features/settings/this-device";
import type { OpenQuestion } from "@/lib/messages/own-message.server";
import { createBrowserSupabaseClient } from "@/lib/supabase/browser";

type AppShellProps = {
  children: ReactNode;
  /** What only the agent can say about a message. */
  openQuestions?: OpenQuestion[];
};

// On a phone these, and "More", are the tabs at the bottom of the screen. Only five fit there, so Policies moves into
// the menu.
const POLICIES = { href: "/policies", label: "Policies" };
const navLinks = [
  { href: "/today", label: "Today" },
  { href: "/clients", label: "Clients" },
  { ...POLICIES, className: "is-wide" },
  { href: "/payments", label: "Payments" },
  { href: "/messages", label: "Messages" },
];

// Pages that are rarely needed.
const moreLinks = [
  { ...POLICIES, className: "is-narrow" },
  { href: "/due", label: "Due lists" },
  { href: "/reminders", label: "Payment reminders" },
  { href: "/commission", label: "Commission" },
  { href: "/insurance-types", label: "Service types" },
  { href: "/import", label: "Import and export" },
  { href: "/phone", label: "Phone app" },
  { href: "/settings", label: "Settings" },
];

export function AppShell({ children, openQuestions = [] }: AppShellProps) {
  const pathname = usePathname();
  const router = useRouter();
  const { addToast } = useToast();
  const { unread, chat } = useMessagePulse();

  function isActive(href: string) {
    return pathname === href || pathname.startsWith(`${href}/`);
  }

  const handleSignOut = useCallback(async () => {
    const supabase = createBrowserSupabaseClient();
    // Only this browser. Without the scope it would also sign the agent out on the phone.
    const { error } = await supabase.auth.signOut({ scope: "local" });

    if (error) {
      // The session is still active, so do not pretend otherwise.
      addToast("Could not sign you out. Check your connection and try again.", "error");
      return;
    }

    // Whoever uses this browser next must not read about new messages.
    await stopNotificationsHere();
    router.push("/login");
    router.refresh();
  }, [router, addToast]);

  const toLink = ({ href, label, className }: { href: string; label: string; className?: string }) => (
    <Link key={href} href={href} className={className} aria-current={isActive(href) ? "page" : undefined}>
      {label}
      {href === "/messages" && unread > 0 && (
        <span className="count">
          {unread}<span className="visually-hidden"> unread</span>
        </span>
      )}
    </Link>
  );

  return (
    <>
      <a href="#main" className="skip-link">Skip to the page</a>
      <header className="app-bar stage">
        <Link className="brand" href="/today">
          <Brand />
        </Link>

        <nav aria-label="Main navigation">
          {navLinks.map(toLink)}
          <MoreMenu activeClass={isActive(POLICIES.href) ? "active-narrow" : moreLinks.some(({ href }) => isActive(href)) ? "active" : undefined}>
            {moreLinks.map(toLink)}
            <button onClick={handleSignOut}>Sign out</button>
          </MoreMenu>
        </nav>

        {/* The list of clients has both of its own. */}
        {pathname !== "/clients" && (
          <div className="app-bar-actions">
            <Link href="/clients?find" className="button button-secondary find">Find</Link>
            <Link href="/clients/new" className="button">Add client</Link>
          </div>
        )}
      </header>
      <main id="main" className="app-main" tabIndex={-1}>
        <OpenQuestions questions={openQuestions} />
        <ChatVersion value={chat}>{children}</ChatVersion>
      </main>
    </>
  );
}
