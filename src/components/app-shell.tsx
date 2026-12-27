"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { cx } from "./ui";
import { ChevronDownIcon, SpinnerIcon, SquaredMark, UsersIcon } from "./icons";
import { ActionMenu } from "./action-menu";
import { setTheme, THEME_OPTIONS, useTheme } from "./theme-toggle";
import { api } from "@/lib/client";
import type { Features } from "@/server/group-data";

/* The masthead spans the full viewport — the wordmark sits at the left edge
   and the account controls at the right — while everything below it stays in
   a measured column. A page whose chrome stops short of the window edge is
   the clearest sign of a container that was never designed, only defaulted. */
export function AppShell({
  user,
  features,
  hero,
  children,
}: {
  /** `waiting`: friend requests and group invites waiting on them, for the Friends badge. */
  user: { name: string; email: string; waiting?: number };
  features: Features;
  hero: React.ReactNode;
  children: React.ReactNode;
}) {
  const router = useRouter();
  const [signingOut, setSigningOut] = useState(false);
  const theme = useTheme();

  async function signOut() {
    setSigningOut(true);
    try {
      await api("/api/auth/logout", { method: "POST" });
      router.push("/login");
      router.refresh();
    } catch {
      setSigningOut(false);
    }
  }

  const initials = user.name
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() ?? "")
    .join("");

  return (
    <div className="flex min-h-dvh flex-col bg-[var(--bg)]">
      {/* Anywhere but prod says so, so a test account on dev is never
          mistaken for the real app, and a test-mode payment never for a
          real one. */}
      {features.appEnv !== "prod" && (
        <div
          role="note"
          className="bg-[var(--warning-subtle)] px-5 py-1 text-center text-[12px] font-medium tracking-wide text-[var(--warning)] sm:px-8"
        >
          {features.appEnv.toUpperCase()}
          {features.stripePayments ? " · Stripe test mode" : ""}
        </div>
      )}
      <div className="relative bg-[var(--masthead)] text-[var(--on-masthead)]">
        <div className="masthead-texture pointer-events-none absolute inset-0" aria-hidden="true" />

        <header className="relative">
          <div className="flex h-16 w-full items-center justify-between gap-4 px-5 sm:px-8">
            <Link
              href="/"
              className="flex items-center gap-2.5 rounded-md transition-opacity duration-150 hover:opacity-85"
            >
              <SquaredMark variant="bare" className="h-7 w-7" />
              <span className="text-[16px] font-semibold tracking-tight">Squared</span>
            </Link>

            <div className="flex items-center gap-2 sm:gap-3">
              <FriendsLink waiting={user.waiting ?? 0} />
              <ActionMenu
                label="Your profile and settings"
                triggerClassName="flex cursor-pointer items-center gap-2.5 rounded-lg transition-opacity duration-150 hover:opacity-85"
                trigger={
                  <>
                    <span
                      aria-hidden="true"
                      className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-white/12 text-[12px] font-semibold ring-1 ring-white/20"
                    >
                      {initials}
                    </span>
                    <span className="hidden text-left leading-tight sm:block">
                      <span className="block text-[13px] font-medium">{user.name}</span>
                      <span className="block text-[12px] text-[var(--on-masthead-muted)]">{user.email}</span>
                    </span>
                    {signingOut ? (
                      <SpinnerIcon className="h-4 w-4 text-[var(--on-masthead-muted)]" />
                    ) : (
                      <ChevronDownIcon className="h-4 w-4 text-[var(--on-masthead-muted)]" />
                    )}
                  </>
                }
                header={
                  <>
                    <p className="truncate text-[14px] font-medium">{user.name}</p>
                    <p className="truncate text-[12px] text-[var(--text-muted)]">{user.email}</p>
                  </>
                }
                entries={[
                  { kind: "link", label: "Account and payment details", href: "/account" },
                  { kind: "separator" },
                  { kind: "heading", label: "Theme" },
                  ...THEME_OPTIONS.map(({ value, label }) => ({
                    kind: "radio" as const,
                    label,
                    checked: theme === value,
                    onSelect: () => setTheme(value),
                  })),
                  { kind: "separator" },
                  { label: "Sign out", onSelect: () => void signOut() },
                ]}
              />
            </div>
          </div>
          <div className="h-px w-full bg-white/10" />
        </header>

        {/* The hero lives inside the dark band, so the page's most important
            number arrives before any card does. */}
        <div className="relative mx-auto w-full max-w-6xl px-5 pb-9 pt-7 sm:px-8">{hero}</div>
      </div>

      <main className="mx-auto w-full max-w-6xl flex-1 px-5 py-8 sm:px-8">{children}</main>

      <footer className="border-t border-[var(--border)] bg-[var(--surface)] pb-[env(safe-area-inset-bottom)]">
        <div className="mx-auto flex w-full max-w-6xl flex-wrap items-center justify-between gap-2 px-5 py-5 sm:px-8">
          <p className="text-[12px] text-[var(--text-faint)]">
            {features.stripePayments
              ? "Bank transfers run through Stripe in test mode. Squared never stores bank details."
              : "Squared records who paid whom. The money moves outside the app."}
          </p>
          <p className="text-[12px] text-[var(--text-faint)]">All amounts in USD</p>
        </div>
      </footer>
    </div>
  );
}

/* "Friends", with a count of what's waiting on them: friend requests and
   group invites. The count is in the link's name too, so a screen reader
   hears it, and it's text, not just a coloured dot. */
function FriendsLink({ waiting }: { waiting: number }) {
  const label = waiting > 0 ? `Friends, ${waiting} waiting` : "Friends";
  return (
    <Link
      href="/friends"
      aria-label={label}
      className={cx(
        "relative inline-flex h-9 items-center gap-2 rounded-lg px-2.5 text-[13px] font-medium sm:px-3",
        "text-[var(--on-masthead-muted)] ring-1 ring-white/15 transition-colors duration-150",
        "hover:bg-white/10 hover:text-[var(--on-masthead)]"
      )}
    >
      <UsersIcon className="h-4 w-4" />
      <span className="hidden sm:inline">Friends</span>
      {waiting > 0 && (
        <span
          aria-hidden="true"
          className="absolute -right-1.5 -top-1.5 grid h-[18px] min-w-[18px] place-items-center rounded-full bg-[#ffab94] px-1 text-[11px] font-semibold leading-none text-[#3a1a10]"
        >
          {waiting > 9 ? "9+" : waiting}
        </span>
      )}
    </Link>
  );
}

/* A figure with its label above it, used across both pages so the same number
   is always presented the same way. */
export function Stat({
  label,
  value,
  tone = "default",
  size = "md",
}: {
  label: string;
  value: string;
  tone?: "default" | "positive" | "negative" | "muted";
  size?: "md" | "lg";
}) {
  return (
    <div>
      <p className="eyebrow text-[var(--on-masthead-muted)]">{label}</p>
      <p
        className={cx(
          "figure mt-1.5",
          size === "lg" ? "text-[40px] leading-none" : "text-[26px] leading-none",
          tone === "positive" && "text-[#7fe3b8]",
          tone === "negative" && "text-[#ffab94]",
          tone === "muted" && "text-[var(--on-masthead-muted)]",
          tone === "default" && "text-[var(--on-masthead)]"
        )}
      >
        {value}
      </p>
    </div>
  );
}
