"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppShell, Stat } from "@/components/app-shell";
import { NavArrow } from "@/components/nav-arrow";
import {
  Alert,
  Badge,
  Button,
  Card,
  CardHeader,
  EmptyState,
  Field,
  Input,
  Skeleton,
  cx,
} from "@/components/ui";
import {
  CardIcon,
  CheckIcon,
  PlusIcon,
  UsersIcon,
} from "@/components/icons";
import { api, UnauthorizedError } from "@/lib/client";
import { formatCents } from "@/lib/format";
import type { SettlementOption } from "@/lib/settlement-modes";
import { SettlementOptionsPicker } from "@/components/settlement-options-picker";
import type { Dashboard } from "@/server/group-data";
import { AddPeopleSheet } from "@/components/add-people-sheet";
import { InviteLinkDialog } from "./groups/[groupId]/invite-link";
import { InvitesCard } from "./invites-card";

type Me = {
  id: string;
  email: string;
  name: string;
  stripeOnboardingStatus: string;
  emailVerified: boolean;
  waiting?: number;
};
type GroupSummary = {
  id: string;
  name: string;
  createdAt: string;
  memberCount: number;
  netCents: number;
  awaitingMyConfirmation: number;
  archivedAt: string | null;
};

/**
 * The dashboard. Its first render arrives from the server with the data
 * already in it (see page.tsx); it only fetches after something changes.
 */
export function DashboardView({
  initial,
  stripeReturn,
  deletedName = null,
  startWith = null,
}: {
  initial: Dashboard;
  /** A friend picked from the Friends page to start a group with. */
  startWith?: { id: string; name: string } | null;
  /** The name of a group just deleted, to say so once. */
  deletedName?: string | null;
  /** Set when Stripe has just sent the user back from onboarding. */
  stripeReturn: "return" | "refresh" | null;
}) {
  const router = useRouter();
  const [me, setMe] = useState<Me | null>(initial.user);
  const [groups, setGroups] = useState<GroupSummary[] | null>(initial.groups);
  const [invites, setInvites] = useState<Dashboard["invitations"]>(initial.invitations);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<"active" | "archived">("active");
  // A group just made: offer to add people to it straight away.
  const [addingTo, setAddingTo] = useState<{ id: string; name: string } | null>(null);
  const [startingWith, setStartingWith] = useState(startWith);
  const [sharingTo, setSharingTo] = useState<{ id: string; name: string } | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const reload = useCallback(() => setReloadKey((k) => k + 1), []);
  const [stripeNotice, setStripeNotice] = useState<string | null>(
    stripeReturn === "refresh"
      ? "That setup link had expired. Opening a fresh one…"
      : null
  );

  // Coming back from Stripe onboarding. "return" means the user left Stripe's
  // flow (finished or not): ask Stripe for the account's state right away
  // rather than waiting on a webhook, so finishing setup shows as finished.
  // "refresh" means the onboarding link expired or was reused: Stripe's
  // documented answer is to make a fresh link and go straight back.
  useEffect(() => {
    if (!stripeReturn) return;
    let cancelled = false;
    // Drop the query string so a reload doesn't repeat this. The history API
    // rather than the router, which would re-render the page on the server.
    window.history.replaceState(null, "", "/");
    if (stripeReturn === "return") {
      api("/api/stripe/sync", { method: "POST" })
        .catch(() => {
          // The webhook will still deliver the status; the Refresh button
          // remains for anyone who wants to ask again.
        })
        .finally(() => {
          if (!cancelled) reload();
        });
    } else {
      api<{ url: string }>("/api/stripe/onboard", { method: "POST" })
        .then(({ url }) => window.location.assign(url))
        .catch((e: unknown) => {
          if (!cancelled) {
            setStripeNotice(
              e instanceof Error ? e.message : "Couldn't reach Stripe."
            );
          }
        });
    }
    return () => {
      cancelled = true;
    };
    // Runs once for the visit that arrived from Stripe.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    // The first render already has the server's data.
    if (reloadKey === 0) return;
    let cancelled = false;
    Promise.all([
      api<{ user: Me }>("/api/auth/me"),
      api<{ groups: GroupSummary[] }>("/api/groups"),
      api<{ invitations: Dashboard["invitations"] }>("/api/invitations"),
    ])
      .then(([meRes, groupsRes, invitesRes]) => {
        if (cancelled) return;
        setMe(meRes.user);
        setGroups(groupsRes.groups);
        setInvites(invitesRes.invitations);
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        if (e instanceof UnauthorizedError) {
          router.push("/login");
          return;
        }
        setError(e instanceof Error ? e.message : "Couldn't load your groups.");
      });
    return () => {
      cancelled = true;
    };
  }, [reloadKey, router]);

  const activeGroups = (groups ?? []).filter((g) => !g.archivedAt);
  const archivedGroups = (groups ?? []).filter((g) => g.archivedAt);
  const shownGroups = tab === "archived" && archivedGroups.length > 0 ? archivedGroups : activeGroups;
  const toConfirm = (groups ?? []).reduce((sum, g) => sum + (g.awaitingMyConfirmation ?? 0), 0);

  const totals = useMemo(() => {
    const owed = (groups ?? [])
      .filter((g) => g.netCents > 0)
      .reduce((sum, g) => sum + g.netCents, 0);
    const owe = (groups ?? [])
      .filter((g) => g.netCents < 0)
      .reduce((sum, g) => sum - g.netCents, 0);
    return { owed, owe, net: owed - owe };
  }, [groups]);

  if (!me || groups === null) {
    return (
      <div>
        <div className="h-16 w-full bg-[var(--masthead)]" />
        <div className="bg-[var(--masthead)] pb-9 pt-7">
          <div className="mx-auto w-full max-w-6xl px-5 sm:px-8">
            <Skeleton className="h-4 w-28 bg-white/10" />
            <Skeleton className="mt-3 h-10 w-52 bg-white/10" />
          </div>
        </div>
        <div className="mx-auto w-full max-w-6xl px-5 py-8 sm:px-8">
          <Skeleton className="h-72 w-full" />
        </div>
      </div>
    );
  }

  return (
    <AppShell
      user={me}
      features={initial.features}
      hero={
        <div className="animate-in">
          <p className="eyebrow text-[var(--on-masthead-muted)]">Overview</p>
          <h1 className="mt-2 text-[28px] font-semibold leading-tight tracking-tight sm:text-[32px]">
            {totals.net === 0
              ? "You're all settled up"
              : totals.net > 0
                ? `You're owed ${formatCents(totals.net)}`
                : `You owe ${formatCents(-totals.net)}`}
          </h1>
          <p className="mt-1.5 max-w-lg text-[14px] leading-relaxed text-[var(--on-masthead-muted)]">
            {groups.length === 0
              ? "Create a group to start tracking shared expenses."
              : `Across ${groups.length} group${groups.length === 1 ? "" : "s"}.`}
          </p>

          {groups.length > 0 && (
            <div className="mt-7 flex flex-wrap gap-x-12 gap-y-5 border-t border-white/10 pt-5">
              <Stat label="Owed to you" value={formatCents(totals.owed)} tone="positive" />
              <Stat label="You owe" value={formatCents(totals.owe)} tone="negative" />
              <Stat
                label="Groups"
                value={String(groups.length)}
                tone="muted"
              />
            </div>
          )}
        </div>
      }
    >
      <div className="animate-in">
        {error && (
          <div className="mb-6">
            <Alert>{error}</Alert>
          </div>
        )}

        {stripeNotice && (
          <div className="mb-4">
            <Alert tone="warning">{stripeNotice}</Alert>
          </div>
        )}
        {!me.emailVerified && <VerifyEmailNotice email={me.email} />}
        <InvitesCard invites={invites} onChanged={reload} />
        {initial.features.stripePayments && (
          <PaymentSetupCard status={me.stripeOnboardingStatus} onChanged={reload} />
        )}

        <div className="mt-6 grid gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
          <Card>
            <CardHeader title="Your groups" description="Balance shown is your position in each." />
            {toConfirm > 0 && (
              <p className="border-b border-[var(--border)] bg-[var(--warning-subtle)] px-5 py-2.5 text-[13px] font-medium text-[var(--warning)]">
                {toConfirm === 1 ? "1 payment to confirm" : `${toConfirm} payments to confirm`}
              </p>
            )}
            {deletedName && (
              <p role="status" className="border-b border-[var(--border)] px-5 py-2.5 text-[13px] text-[var(--text-muted)]">
                Deleted {deletedName}.
              </p>
            )}
            {archivedGroups.length > 0 && (
              <div role="tablist" aria-label="Which groups" className="flex gap-1 border-b border-[var(--border)] px-3 pt-2">
                {(["active", "archived"] as const).map((t) => (
                  <button
                    key={t}
                    role="tab"
                    id={`tab-${t}`}
                    aria-selected={tab === t}
                    aria-controls="group-list"
                    tabIndex={tab === t ? 0 : -1}
                    onClick={() => setTab(t)}
                    onKeyDown={(e) => {
                      if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
                        const next = tab === "active" ? "archived" : "active";
                        setTab(next);
                        document.getElementById(`tab-${next}`)?.focus();
                      }
                    }}
                    className={cx(
                      "-mb-px min-h-11 cursor-pointer border-b-2 px-3 text-[14px] font-medium transition-colors duration-150",
                      tab === t
                        ? "border-[var(--brand)] text-[var(--text)]"
                        : "border-transparent text-[var(--text-muted)] hover:text-[var(--text)]"
                    )}
                  >
                    {t === "active" ? `Active (${activeGroups.length})` : `Archived (${archivedGroups.length})`}
                  </button>
                ))}
              </div>
            )}
            {shownGroups.length === 0 ? (
              <EmptyState
                icon={<UsersIcon className="h-5 w-5" />}
                title={archivedGroups.length > 0 ? "No active groups" : "No groups yet"}
                description={
                  archivedGroups.length > 0
                    ? "Your other groups are under Archived. Create a new one to start tracking again."
                    : "A group is where you and your friends log shared expenses. Create your first one to get started."
                }
              />
            ) : (
              <ul
                id="group-list"
                role={archivedGroups.length > 0 ? "tabpanel" : undefined}
                aria-labelledby={archivedGroups.length > 0 ? `tab-${tab}` : undefined}
                className="divide-y divide-[var(--border)]"
              >
                {shownGroups.map((g) => (
                  <li key={g.id}>
                    <Link
                      href={`/groups/${g.id}`}
                      className="group relative flex items-center gap-4 py-4 pl-5 pr-4 transition-colors duration-150 hover:bg-[var(--surface-subtle)]"
                    >
                      {/* A colored edge marks direction before the eye reaches
                          the number — quicker to scan down a long list. */}
                      <span
                        aria-hidden="true"
                        className={cx(
                          "absolute inset-y-0 left-0 w-[3px]",
                          g.netCents > 0 && "bg-[var(--positive)]",
                          g.netCents < 0 && "bg-[var(--negative)]",
                          g.netCents === 0 && "bg-transparent"
                        )}
                      />
                      <div className="min-w-0 flex-1">
                        <p className="flex min-w-0 items-center gap-2">
                          <span className="truncate text-[15px] font-medium">{g.name}</span>
                          {g.awaitingMyConfirmation > 0 && (
                            <span className="shrink-0">
                              <Badge tone="warning">
                                {g.awaitingMyConfirmation} to confirm
                              </Badge>
                            </span>
                          )}
                        </p>
                        <p className="mt-0.5 flex items-center gap-1.5 text-[13px] text-[var(--text-muted)]">
                          <UsersIcon className="h-3.5 w-3.5" />
                          {g.memberCount} member{g.memberCount === 1 ? "" : "s"}
                        </p>
                      </div>

                      <div className="text-right">
                        <p
                          className={cx(
                            "figure text-[17px]",
                            g.netCents > 0 && "text-[var(--positive)]",
                            g.netCents < 0 && "text-[var(--negative)]",
                            g.netCents === 0 && "text-[var(--text-faint)]"
                          )}
                        >
                          {formatCents(Math.abs(g.netCents))}
                        </p>
                        <p className="mt-0.5 text-[12px] text-[var(--text-muted)]">
                          {g.netCents > 0
                            ? "owed to you"
                            : g.netCents < 0
                              ? "you owe"
                              : "settled"}
                        </p>
                      </div>

                      <NavArrow className="h-4 w-4 shrink-0 text-[var(--text-faint)] transition-transform duration-150 group-hover:translate-x-0.5 group-hover:text-[var(--brand)]" />
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <CreateGroupCard
            startWith={startingWith}
            onCreated={(group) => {
              reload();
              setAddingTo(group);
            }}
            stripeAvailable={initial.features.stripePayments}
          />
        </div>
      </div>
      {addingTo && (
        <AddPeopleSheet
          groupId={addingTo.id}
          groupName={addingTo.name}
          open
          dismissLabel="Skip for now"
          preselect={startingWith ? [startingWith.id] : []}
          onClose={() => {
            setAddingTo(null);
            setStartingWith(null);
          }}
          onSent={() => router.push(`/groups/${addingTo.id}`)}
          onShareLink={() => {
            setSharingTo(addingTo);
            setAddingTo(null);
          }}
        />
      )}
      {sharingTo && <InviteLinkDialog groupId={sharingTo.id} groupName={sharingTo.name} isOwner onClose={() => setSharingTo(null)} />}
    </AppShell>
  );
}

function CreateGroupCard({
  onCreated,
  stripeAvailable,
  startWith = null,
}: {
  onCreated: (group: { id: string; name: string }) => void;
  stripeAvailable: boolean;
  startWith?: { id: string; name: string } | null;
}) {
  const nameRef = useRef<HTMLInputElement>(null);
  // Arriving from "Start a group with…": straight to the name.
  useEffect(() => {
    if (!startWith) return;
    nameRef.current?.scrollIntoView({ block: "center" });
    nameRef.current?.focus({ preventScroll: true });
  }, [startWith]);
  const [name, setName] = useState("");
  // Payment app by default: real money through apps people already use,
  // confirmed by whoever it was sent to.
  const [options, setOptions] = useState<SettlementOption[]>(["payment_app"]);
  const [fieldError, setFieldError] = useState<string | undefined>();
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [justCreated, setJustCreated] = useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setFormError(null);
    if (!name.trim()) {
      setFieldError("Give the group a name.");
      return;
    }
    setFieldError(undefined);
    setSubmitting(true);
    try {
      const { group } = await api<{ group: { id: string; name: string } }>("/api/groups", {
        method: "POST",
        body: { name: name.trim(), settlementOptions: options },
      });
      setName("");
      setOptions(["payment_app"]);
      onCreated(group);
      setJustCreated(true);
      setTimeout(() => setJustCreated(false), 2500);
    } catch (e) {
      setFormError(e instanceof Error ? e.message : "Couldn't create the group.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Card className="h-fit">
      <CardHeader title="New group" description="A trip, an apartment, a dinner club." />
      <form onSubmit={submit} noValidate className="flex flex-col gap-4 p-5">
        {formError && <Alert>{formError}</Alert>}
        {startWith && (
          <p className="rounded-lg bg-[var(--brand-subtle)] px-3 py-2 text-[13px] text-[var(--text)]">
            Starting a group with <span className="font-medium">{startWith.name}</span>. Name it, and you can invite them next.
          </p>
        )}
        {justCreated && (
          <div className="flex items-center gap-2 rounded-lg border border-[var(--positive)]/25 bg-[var(--positive-subtle)] px-3 py-2 text-[13px] text-[var(--positive)]">
            <CheckIcon className="h-4 w-4" />
            Group created.
          </div>
        )}
        <Field label="Group name" error={fieldError} required>
          {({ id, describedBy, invalid }) => (
            <Input
              ref={nameRef}
              id={id}
              aria-describedby={describedBy}
              placeholder="Barcelona trip"
              maxLength={100}
              value={name}
              invalid={invalid}
              onChange={(e) => {
                setName(e.target.value);
                if (fieldError) setFieldError(undefined);
              }}
            />
          )}
        </Field>
        <SettlementOptionsPicker value={options} onChange={setOptions} stripeAvailable={stripeAvailable} />
        <Button type="submit" loading={submitting} className="w-full">
          <PlusIcon className="h-4 w-4" />
          Create group
        </Button>
      </form>
    </Card>
  );
}

const STATUS_COPY: Record<
  string,
  {
    tone: "warning" | "positive" | "negative";
    label: string;
    detail: string;
    action: string | null;
  }
> = {
  not_started: {
    tone: "warning",
    label: "Payments not set up",
    detail:
      "Connect a payout account to receive money when someone settles up with you. You can still log expenses and pay others without it.",
    action: "Set up payments",
  },
  pending: {
    tone: "warning",
    label: "Setup in progress",
    detail:
      "Stripe still needs a few details before you can receive money. Picking up where you left off takes about a minute.",
    action: "Finish setup",
  },
  restricted: {
    tone: "negative",
    label: "Payments restricted",
    detail:
      "Stripe needs more information before you can receive money. Until it's resolved, others can't settle up with you.",
    action: "Review with Stripe",
  },
  active: {
    tone: "positive",
    label: "Payments active",
    detail: "You're set up to receive money when someone settles up with you.",
    action: null,
  },
};

function PaymentSetupCard({
  status,
  onChanged,
}: {
  status: string;
  onChanged: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const copy = STATUS_COPY[status] ?? STATUS_COPY.not_started;
  const done = status === "active";

  async function startOnboarding() {
    setError(null);
    setStarting(true);
    try {
      const { url } = await api<{ url: string }>("/api/stripe/onboard", {
        method: "POST",
      });
      window.location.assign(url);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't reach Stripe.");
      setStarting(false);
    }
  }

  async function refreshStatus() {
    setError(null);
    setSyncing(true);
    try {
      await api("/api/stripe/sync", { method: "POST" });
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't refresh status.");
    } finally {
      setSyncing(false);
    }
  }

  return (
    <Card
      className={cx(
        "overflow-hidden",
        !done && "border-[var(--warning)]/30"
      )}
    >
      <div className="flex flex-wrap items-start justify-between gap-4 p-5">
        <div className="flex gap-3.5">
          <div
            className={cx(
              "mt-0.5 grid h-10 w-10 shrink-0 place-items-center rounded-xl",
              done
                ? "bg-[var(--positive-subtle)] text-[var(--positive)]"
                : "bg-[var(--warning-subtle)] text-[var(--warning)]"
            )}
          >
            <CardIcon className="h-5 w-5" />
          </div>
          <div className="max-w-xl">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-[15px] font-semibold tracking-tight">{copy.label}</h2>
              <Badge tone={copy.tone}>
                {done && <CheckIcon className="h-3 w-3" />}
                {status.replace("_", " ")}
              </Badge>
            </div>
            <p className="mt-1 text-[13px] leading-relaxed text-[var(--text-muted)]">
              {copy.detail}
            </p>
          </div>
        </div>

        <div className="flex gap-2">
          {status !== "not_started" && (
            <Button variant="secondary" size="sm" onClick={refreshStatus} loading={syncing}>
              Refresh
            </Button>
          )}
          {copy.action && (
            <Button size="sm" onClick={startOnboarding} loading={starting}>
              {copy.action}
            </Button>
          )}
        </div>
      </div>
      {error && (
        <div className="px-5 pb-5">
          <Alert>{error}</Alert>
        </div>
      )}
    </Card>
  );
}

/**
 * Until the address is confirmed, once, this stays on the dashboard. It isn't
 * dismissible: confirming is the only way to make it go, and it's one click
 * in an email.
 */
function VerifyEmailNotice({ email }: { email: string }) {
  const [state, setState] = useState<"idle" | "sending" | "sent" | "error">("idle");
  const [error, setError] = useState<string | null>(null);
  return (
    <section
      aria-label="Confirm your email"
      className="mb-6 flex flex-wrap items-center gap-3 rounded-xl border border-[var(--warning)]/30 bg-[var(--warning-subtle)] px-4 py-3"
    >
      <p className="min-w-0 flex-1 text-[14px] leading-relaxed">
        <span className="font-medium">Confirm your email.</span>{" "}
        <span className="text-[var(--text-muted)]">
          {state === "sent"
            ? `Sent. Check ${email} for the link.`
            : `We sent a link to ${email}. You only need to do this once.`}
        </span>
        {error && <span className="block text-[var(--negative)]">{error}</span>}
      </p>
      <Button
        variant="secondary"
        size="sm"
        className="h-11 w-full sm:h-9 sm:w-auto"
        loading={state === "sending"}
        disabled={state === "sent"}
        onClick={async () => {
          setState("sending");
          setError(null);
          try {
            const res = await api<{ alreadyVerified: boolean }>("/api/auth/verify-email", { method: "POST" });
            if (res.alreadyVerified) window.location.reload();
            else setState("sent");
          } catch (e) {
            setState("error");
            setError(e instanceof Error ? e.message : "Couldn't send it.");
          }
        }}
      >
        {state === "sent" ? "Sent" : "Send the link again"}
      </Button>
    </section>
  );
}

