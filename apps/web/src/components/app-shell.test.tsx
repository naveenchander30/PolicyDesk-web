import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AppShell } from "./app-shell";
import { ToastProvider } from "./toast-context";

const push = vi.fn();
const signOut = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, refresh: vi.fn() }),
  usePathname: () => "/today"
}));

vi.mock("@/lib/supabase/browser", () => ({
  createBrowserSupabaseClient: () => ({ auth: { signOut } })
}));

function renderShell() {
  render(
    <ToastProvider>
      <AppShell>
        <h1>Some page</h1>
      </AppShell>
    </ToastProvider>
  );
}

async function signOutFromMenu() {
  await userEvent.click(screen.getByRole("button", { name: "More" }));
  await userEvent.click(screen.getByRole("button", { name: "Sign out" }));
}

describe("AppShell", () => {
  beforeEach(() => {
    push.mockReset();
    signOut.mockReset().mockResolvedValue({ error: null });
  });

  it("renders navigation and page content", () => {
    renderShell();

    expect(screen.getByText("PolicyDesk")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Today" })).toHaveAttribute(
      "href",
      "/today"
    );
    expect(screen.getByRole("heading", { name: "Some page" })).toBeInTheDocument();
  });

  it("says which page is open", () => {
    renderShell();

    expect(screen.getByRole("link", { name: "Today" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("link", { name: "Clients" })).not.toHaveAttribute("aria-current");
  });

  it("keeps rarely needed pages in a menu that Escape and a click elsewhere close", async () => {
    renderShell();
    const more = screen.getByRole("button", { name: "More" });
    expect(screen.queryByRole("link", { name: "Service types" })).not.toBeInTheDocument();

    await userEvent.click(more);
    expect(more).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("link", { name: "Service types" })).toHaveAttribute("href", "/insurance-types");

    await userEvent.tab();
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("link", { name: "Service types" })).not.toBeInTheDocument();
    expect(more).toHaveFocus();

    await userEvent.click(more);
    await userEvent.click(screen.getByRole("heading", { name: "Some page" }));
    expect(more).toHaveAttribute("aria-expanded", "false");
  });

  it("goes to the login page after signing out", async () => {
    renderShell();
    await signOutFromMenu();

    expect(push).toHaveBeenCalledWith("/login");
  });

  it("signs out this browser only", async () => {
    renderShell();
    await signOutFromMenu();

    expect(signOut).toHaveBeenCalledWith({ scope: "local" });
  });

  it("says so when signing out failed", async () => {
    signOut.mockResolvedValue({ error: { message: "Failed to fetch" } });
    renderShell();
    await signOutFromMenu();

    expect(await screen.findByText(/could not sign you out/i)).toBeInTheDocument();
    expect(push).not.toHaveBeenCalled();
  });
});
