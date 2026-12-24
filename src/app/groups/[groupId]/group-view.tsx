"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { AppShell, Stat } from "@/components/app-shell";
import {
  Alert,
  Avatar,
  Badge,
  Button,
  Card,
  CardHeader,
  CollapsibleCard,
  ConfirmDialog,
  Dialog,
  EmptyState,
  Field,
  IconButton,
  Input,
  Select,
  Skeleton,
  cx,
} from "@/components/ui";
import { ExpenseForm, type FormMember } from "@/components/expense-form";
import { NavArrow } from "@/components/nav-arrow";
import {
  AlertIcon,
  ArrowRightIcon,
  CheckIcon,
  PencilIcon,
  PlusIcon,
  ReceiptIcon,
  ScalesIcon,
  TrashIcon,
  SettingsIcon,
  UsersIcon,
  XIcon,
} from "@/components/icons";
import { api, UnauthorizedError } from "@/lib/client";
import type { StoredItemization } from "@/db/schema";
import { canModifyExpense } from "@/lib/expense-rules";
import { formatCents, timeAgo } from "@/lib/format";
import type { ScannedReceipt } from "@/lib/scanned-receipt";
import type { SettlementOption } from "@/lib/settlement-modes";
import { describeSettlement } from "@/lib/settlement-ui";
import { SettlementOptionsPicker } from "@/components/settlement-options-picker";
import { PendingConfirmations, SettleUpCard, type SettleMember } from "./settle-up";
import { InviteLinkButton, InviteLinkDialog } from "./invite-link";
import { AddPeopleSheet, describeInviteResult, type InviteResult } from "@/components/add-people-sheet";
import type { Features, GroupOverview } from "@/server/group-data";

type Me = { id: string; name: string; email: string };
type Member = SettleMember & { email: string };
type Group = {
  id: string;
  name: string;
  createdBy: string;
  settlementOptions: SettlementOption[];
  archivedAt: string | null;
};
type Invitation = GroupOverview["invitations"][number];
type Guest = {
  id: string;
  name: string;
  sponsorUserId: string;
  sponsorName: string;
};
type Expense = {
  id: string;
  paidBy: string;
  description: string;
  amountCents: number;
  splitType: string;
  createdAt: string;
  shares: {
    userId: string;
    owedCents: number;
    shareCount: number;
    coveredBy: string | null;
    name: string;
    invited: boolean;
    counts: boolean;
  }[];
  guests: { guestId: string; name: string; sponsorUserId: string }[];
  itemization: StoredItemization | null;
  needsResplitFor: string[];
};
type Transfer = { fromUser: string; toUser: string; amountCents: number };
type Balances = {
  balances: { userId: string; name: string; netCents: number; invited?: boolean }[];
  suggestedTransfers: Transfer[];
};
type Settlement = {
  id: string;
  fromUser: string;
  toUser: string;
  amountCents: number;
  method: string;
  status: string;
  paymentApp: string | null;
  stripePaymentMethodType: string | null;
  resolvedBy: string | null;
  declineReason: string | null;
  createdAt: string;
};

/**
 * The group page. Its first render arrives from the server with the data
 * already in it (see page.tsx), so there is no loading state to sit through;
 * after a change, it refreshes everything with one request to /overview.
 */
export function GroupView({
  groupId,
  initial,
  initialError,
  justJoined = false,
}: {
  groupId: string;
  initial: GroupOverview | null;
  /** Arrived from an invite link that just added them. */
  justJoined?: boolean;
  initialError: string | null;
}) {
  const router = useRouter();

  const [me, setMe] = useState<Me | null>(initial?.user ?? null);
  const [group, setGroup] = useState<Group | null>(initial?.group ?? null);
  const [members, setMembers] = useState<Member[]>(initial?.members ?? []);
  const [guests, setGuests] = useState<Guest[]>(initial?.guests ?? []);
  const [invitations, setInvitations] = useState<Invitation[]>(initial?.invitations ?? []);
  const [scanEnabled, setScanEnabled] = useState(initial?.scanEnabled ?? false);
  // Off until the server says otherwise, so a page that arrived without data
  // never flashes Stripe controls the deployment doesn't offer.
  const [features, setFeatures] = useState<Features>(
    initial?.features ?? { stripePayments: false, appEnv: "prod" }
  );
  const [expenses, setExpenses] = useState<Expense[]>(initial?.expenses ?? []);
  const [balances, setBalances] = useState<Balances | null>(
    initial?.balances ?? null
  );
  const [settlements, setSettlements] = useState<Settlement[]>(
    initial?.settlements ?? []
  );
  const [error, setError] = useState<string | null>(initialError);
  const [reloadKey, setReloadKey] = useState(0);

  // Only handed to the form when the feature is switched on, so the button is
  // simply absent rather than present and failing.
  const scanReceipt = useCallback(
    async (photo: Blob) => {
      const form = new FormData();
      form.append("image", photo, "receipt.jpg");
      const { receipt } = await api<{ receipt: ScannedReceipt }>(
        `/api/groups/${groupId}/receipt-scan`,
        { method: "POST", body: form }
      );
      return receipt;
    },
    [groupId]
  );

  // Every mutation calls this. One fetch of everything keeps the balances,
  // the expense list, and the settle-up plan from ever disagreeing with each
  // other on screen.
  const reload = useCallback(() => setReloadKey((k) => k + 1), []);

  useEffect(() => {
    // The first render already has the server's data; only fetch when
    // something changed, or when the server couldn't load it.
    if (reloadKey === 0 && (initial || initialError)) return;
    let cancelled = false;
    api<GroupOverview>(`/api/groups/${groupId}/overview`)
      .then((data) => {
        if (cancelled) return;
        setMe(data.user);
        setGroup(data.group);
        setMembers(data.members);
        setGuests(data.guests);
        setInvitations(data.invitations);
        setScanEnabled(data.scanEnabled);
        setFeatures(data.features);
        setExpenses(data.expenses);
        setBalances(data.balances);
        setSettlements(data.settlements);
        setError(null);
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        if (e instanceof UnauthorizedError) {
          router.push("/login");
          return;
        }
        setError(e instanceof Error ? e.message : "Couldn't load this group.");
      });
    return () => {
      cancelled = true;
    };
    // initial and initialError are the server's first answer and never
    // change for this mounted page, so they are deliberately not dependencies.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groupId, reloadKey, router]);

  // Invited friends who can be put in an expense before they join.
  const invitees: FormMember[] = useMemo(
    () =>
      invitations
        .filter((i) => i.splittableUserId)
        .map((i) => ({ id: i.splittableUserId!, name: `${i.label} (invited)`, invited: true })),
    [invitations]
  );
  const nameOf = useCallback(
    (userId: string) =>
      members.find((m) => m.id === userId)?.name ??
      balances?.balances.find((b) => b.userId === userId)?.name ??
      invitations.find((i) => i.splittableUserId === userId)?.label ??
      "Unknown",
    [members, balances, invitations]
  );

  if (error && !group) {
    return (
      <div className="mx-auto w-full max-w-5xl px-5 py-16">
        <Card className="p-8">
          <EmptyState
            icon={<AlertIcon className="h-5 w-5" />}
            title="This group isn't available"
            description={error}
            action={
              <Link href="/">
                <Button variant="secondary" size="sm">
                  Back to your groups
                </Button>
              </Link>
            }
          />
        </Card>
      </div>
    );
  }

  if (!me || !group || !balances) {
    return (
      <div>
        <div className="h-16 w-full bg-[var(--masthead)]" />
        <div className="bg-[var(--masthead)] pb-9 pt-7">
          <div className="mx-auto w-full max-w-6xl px-5 sm:px-8">
            <Skeleton className="h-4 w-24 bg-white/10" />
            <Skeleton className="mt-3 h-9 w-64 bg-white/10" />
          </div>
        </div>
        <div className="mx-auto w-full max-w-6xl px-5 py-8 sm:px-8">
          <Skeleton className="h-72 w-full" />
        </div>
      </div>
    );
  }

  const myBalance =
    balances.balances.find((b) => b.userId === me.id)?.netCents ?? 0;

  const totalSpend = expenses.reduce((sum, e) => sum + e.amountCents, 0);

  return (
    <AppShell
      user={me}
      features={features}
      hero={
        <div className="animate-in">
          <Link
            href="/"
            className="eyebrow inline-flex items-center gap-1.5 rounded-md text-[var(--on-masthead-muted)] transition-colors duration-150 hover:text-[var(--on-masthead)]"
          >
            <NavArrow className="h-3.5 w-3.5" back />
            All groups
          </Link>

          <div className="mt-3 flex flex-wrap items-end justify-between gap-x-8 gap-y-5">
            <div className="min-w-0">
              <h1 className="truncate text-[28px] font-semibold leading-tight tracking-tight sm:text-[34px]">
                {group.name}
              </h1>
              {!group.archivedAt && group.createdBy !== me.id && (
                <div className="mt-3 w-fit">
                  <InviteLinkButton groupId={groupId} groupName={group.name} isOwner={false} />
                </div>
              )}
              {group.createdBy === me.id && (
                <div className="mt-3 flex flex-wrap gap-2">
                  {!group.archivedAt && <InviteLinkButton groupId={groupId} groupName={group.name} isOwner />}
                  {!group.archivedAt && (
                    <SettleOptionsButton
                      groupId={groupId}
                      current={group.settlementOptions}
                      stripeAvailable={features.stripePayments}
                      onSaved={reload}
                    />
                  )}
                  <LifecycleButton
                    groupId={groupId}
                    groupName={group.name}
                    archived={group.archivedAt !== null}
                    blocker={closeBlocker(balances.balances, settlements, me.id)}
                    onArchived={() => {
                      // The server has confirmed it: show the archived view at
                      // once rather than after the refresh comes back.
                      setGroup((g) => (g ? { ...g, archivedAt: new Date().toISOString() } : g));
                      reload();
                    }}
                    onDeleted={() => router.push(`/?deleted=${encodeURIComponent(group.name)}`)}
                  />
                </div>
              )}
              <p className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[14px] text-[var(--on-masthead-muted)]">
                <span className="inline-flex items-center gap-1.5">
                  <UsersIcon className="h-4 w-4" />
                  {members.length} member{members.length === 1 ? "" : "s"}
                </span>
                <span aria-hidden="true">·</span>
                <span>{expenses.length} expense{expenses.length === 1 ? "" : "s"}</span>
                <span aria-hidden="true">·</span>
                <span className="tnum">{formatCents(totalSpend)} tracked</span>
              </p>
            </div>

            {/* The one figure the page exists to answer, sized so it is read
                first and never confused with a button. */}
            <div className="flex flex-wrap gap-x-10 gap-y-5">
              <Stat
                label={
                  myBalance === 0
                    ? "Settled up"
                    : myBalance > 0
                      ? "You are owed"
                      : "You owe"
                }
                value={formatCents(Math.abs(myBalance))}
                size="lg"
                tone={
                  myBalance === 0 ? "muted" : myBalance > 0 ? "positive" : "negative"
                }
              />
              {balances.suggestedTransfers.length > 0 && (
                <Stat
                  label="Transfers to clear"
                  value={String(balances.suggestedTransfers.length)}
                  tone="muted"
                />
              )}
            </div>
          </div>
        </div>
      }
    >
      <div className="animate-in">
        {error && (
          <div className="mb-6">
            <Alert>{error}</Alert>
          </div>
        )}

        {/* min-w-0 on both columns: without it a grid track sizes to its
            content's min-content width, and one nowrap control inside a card
            silently widens the whole page past the viewport on a phone. */}
        <div className="mt-7 grid gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
          <div className="flex min-w-0 flex-col gap-6">
            {justJoined && <JoinedBanner groupName={group.name} />}
            {group.archivedAt && (
              <ArchivedBanner
                groupId={groupId}
                archivedAt={group.archivedAt}
                isCreator={group.createdBy === me.id}
                onRestored={() => {
                  setGroup((g) => (g ? { ...g, archivedAt: null } : g));
                  reload();
                }}
              />
            )}
            {!group.archivedAt && (
            <>
            <PendingConfirmations
              groupId={groupId}
              settlements={settlements}
              meId={me.id}
              nameOf={nameOf}
              onChanged={reload}
            />
            <AddHandlesBanner
              groupId={groupId}
              groupName={group.name}
              show={group.settlementOptions.includes("payment_app") && !hasAnyApp(members.find((m) => m.id === me.id))}
            />
            <SettleUpCard
              groupId={groupId}
              options={group.settlementOptions}
              suggestedTransfers={balances.suggestedTransfers}
              members={members}
              settlements={settlements}
              meId={me.id}
              nameOf={nameOf}
              onChanged={reload}
            />
            </>
            )}
            {!group.archivedAt && (
            <AddExpenseCard
              invitees={invitees}
              groupId={groupId}
              members={members}
              guests={guests}
              meId={me.id}
              onChanged={reload}
              onScanReceipt={scanEnabled ? scanReceipt : undefined}
            />
            )}
            <ExpenseList
              invitees={invitees}
              readOnly={group.archivedAt !== null}
              groupId={groupId}
              expenses={expenses}
              members={members}
              groupGuests={guests}
              onScanReceipt={scanEnabled ? scanReceipt : undefined}
              nameOf={nameOf}
              meId={me.id}
              createdBy={group.createdBy}
              onChanged={reload}
            />
            <SettlementHistory settlements={settlements} nameOf={nameOf} meId={me.id} />
          </div>

          <div className="flex min-w-0 flex-col gap-6">
            <BalancesCard balances={balances} meId={me.id} />
            <MembersCard
              readOnly={group.archivedAt !== null}
              groupName={group.name}
              groupId={groupId}
              stripePayments={features.stripePayments}
              members={members}
              invitations={invitations}
              meId={me.id}
              createdBy={group.createdBy}
              onChanged={reload}
              onLeft={() => router.push("/")}
            />
            <GuestsCard
              readOnly={group.archivedAt !== null}
              groupId={groupId}
              guests={guests}
              members={members}
              meId={me.id}
              onChanged={reload}
            />
          </div>
        </div>
      </div>
    </AppShell>
  );
}

function BalancesCard({
  balances,
  meId,
}: {
  balances: Balances;
  meId: string;
}) {
  const unsettled = balances.balances.filter((b) => b.netCents !== 0).length;
  const settled = unsettled === 0;

  return (
    <CollapsibleCard
      title="Balances"
      description="Net position per member."
      storageKey="balances"
      summary={
        unsettled === 0
          ? "Everyone's square"
          : `${unsettled} ${unsettled === 1 ? "person is" : "people are"} not square yet`
      }
    >
      {settled ? (
        <EmptyState
          icon={<ScalesIcon className="h-5 w-5" />}
          title="Everyone's square"
          description="No one owes anyone anything in this group right now."
        />
      ) : (
        <ul className="divide-y divide-[var(--border)]">
          {balances.balances.map((b) => (
            <li key={b.userId} className="flex items-center gap-3 px-5 py-3">
              <Avatar name={b.name} />
              <span className="min-w-0 flex-1 truncate text-[14px] font-medium">
                {b.name}
                {b.userId === meId && (
                  <span className="ml-1.5 text-[12px] font-normal text-[var(--text-faint)]">
                    you
                  </span>
                )}
                {b.invited && (
                  <span className="ml-1.5 text-[12px] font-normal text-[var(--text-faint)]">
                    invited
                  </span>
                )}
              </span>
              <span className="shrink-0 text-right">
                <span
                  className={cx(
                    "tnum block text-[14px] font-semibold",
                    b.netCents > 0 && "text-[var(--positive)]",
                    b.netCents < 0 && "text-[var(--negative)]",
                    b.netCents === 0 && "text-[var(--text-faint)]"
                  )}
                >
                  {formatCents(Math.abs(b.netCents))}
                </span>
                <span className="block text-[12px] text-[var(--text-muted)]">
                  {b.netCents > 0 ? "is owed" : b.netCents < 0 ? "owes" : "settled"}
                </span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </CollapsibleCard>
  );
}

const SPLIT_LABEL: Record<string, string> = {
  equal: "Split equally",
  exact: "Exact amounts",
  percentage: "By percentage",
};

function ExpenseList({
  invitees = [],
  readOnly = false,
  groupId,
  expenses,
  members,
  groupGuests,
  onScanReceipt,
  nameOf,
  meId,
  createdBy,
  onChanged,
}: {
  invitees?: FormMember[];
  readOnly?: boolean;
  groupId: string;
  expenses: Expense[];
  members: Member[];
  groupGuests: Guest[];
  onScanReceipt?: (photo: Blob) => Promise<ScannedReceipt>;
  nameOf: (id: string) => string;
  meId: string;
  createdBy: string;
  onChanged: () => void;
}) {
  const splitMembers: FormMember[] = [...members.map((m) => ({ id: m.id, name: m.name })), ...invitees];
  const [editing, setEditing] = useState<Expense | null>(null);
  const [deleting, setDeleting] = useState<Expense | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function confirmDelete() {
    if (!deleting) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/api/groups/${groupId}/expenses/${deleting.id}`, { method: "DELETE" });
      setDeleting(null);
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't delete that expense.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <CollapsibleCard
        title="Expenses"
        description="Most recent first."
        storageKey="expenses"
        summary={
          expenses.length === 0
            ? "Nothing logged yet"
            : `${expenses.length} logged \u00b7 ${formatCents(
                expenses.reduce((sum, e) => sum + e.amountCents, 0)
              )} tracked`
        }
      >
        {expenses.length === 0 ? (
          <EmptyState
            icon={<ReceiptIcon className="h-5 w-5" />}
            title="No expenses yet"
            description="Add the first shared cost above and everyone's balance updates immediately."
          />
        ) : (
          <ul className="divide-y divide-[var(--border)]">
            {expenses.map((expense) => {
              const mine = expense.paidBy === meId;
              // Same rule the API enforces, so a row never offers an action
              // the server would refuse.
              const canModify = !readOnly && canModifyExpense({
                actorId: meId,
                expensePaidBy: expense.paidBy,
                groupCreatedBy: createdBy,
              }).ok;
              return (
                <li key={expense.id} className="group/row px-5 py-4">
                  {/* The description wraps rather than truncating: on a
                      phone a clipped "Dinner at El F…" is the one thing in
                      the row you cannot reconstruct from context. */}
                  <div className="flex items-baseline justify-between gap-3">
                    <p className="min-w-0 flex-1 text-[15px] font-medium break-words">
                      {expense.description}
                    </p>
                    <p className="figure shrink-0 text-[16px]">
                      {formatCents(expense.amountCents)}
                    </p>
                  </div>
                  <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-[var(--text-muted)]">
                    <span>{mine ? "You" : nameOf(expense.paidBy)} paid</span>
                    <span aria-hidden="true">·</span>
                    <Badge>
                      {expense.itemization
                        ? "Itemised"
                        : (SPLIT_LABEL[expense.splitType] ?? expense.splitType)}
                    </Badge>
                    <span aria-hidden="true">·</span>
                    <time dateTime={expense.createdAt}>
                      {new Date(expense.createdAt).toLocaleDateString(undefined, {
                        month: "short",
                        day: "numeric",
                      })}
                    </time>
                    {/* Actions belong to whoever paid, and to the group's
                        owner, and sit at the end of the meta line so they
                        never eat the description's width. On a pointer
                        device they stay hidden until the row is hovered or
                        focused; on a touch screen, where neither happens,
                        they are always visible. */}
                    {canModify && (
                      <div className="-my-2 ml-auto flex shrink-0 gap-0.5 transition-opacity duration-150 focus-within:opacity-100 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover/row:opacity-100">
                        <IconButton
                          label={mine ? "Edit expense" : `Edit ${nameOf(expense.paidBy)}'s expense`}
                          onClick={() => setEditing(expense)}
                        >

                          <PencilIcon className="h-4 w-4" />
                        </IconButton>
                        <IconButton
                          label={
                            mine
                              ? "Delete expense"
                              : `Delete ${nameOf(expense.paidBy)}'s expense`
                          }
                          onClick={() => setDeleting(expense)}
                          className="hover:text-[var(--negative)]"
                        >
                          <TrashIcon className="h-4 w-4" />
                        </IconButton>
                      </div>
                    )}
                  </div>
                  <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-[var(--text-muted)]">
                    {expense.shares.map((sh) => {
                      const who = sh.userId === meId ? "You" : sh.name;
                      // Somebody else picked this up. Their row stays so the
                      // expense still shows they were there, owing nothing.
                      if (sh.coveredBy) {
                        return (
                          <li key={sh.userId}>
                            {who} covered by{" "}
                            {sh.coveredBy === meId ? "you" : nameOf(sh.coveredBy)}
                          </li>
                        );
                      }
                      return (
                        <li key={sh.userId} className={cx("tnum", !sh.counts && "line-through")}>
                          {who}
                          {sh.invited && sh.counts && <span className="ml-1 text-[var(--text-faint)]">(invited)</span>}
                          {sh.shareCount > 1 && (
                            <span className="ml-1 font-medium text-[var(--brand)]">
                              &times;{sh.shareCount}
                            </span>
                          )}{" "}
                          <span className="font-medium text-[var(--text)]">
                            {formatCents(sh.owedCents)}
                          </span>
                        </li>
                      );
                    })}
                    {expense.guests.map((g) => (
                      <li key={g.guestId}>
                        {g.name} (guest) covered by{" "}
                        {g.sponsorUserId === meId ? "you" : nameOf(g.sponsorUserId)}
                      </li>
                    ))}
                  </ul>
                  {expense.needsResplitFor.length > 0 && (
                    <p className="mt-2 flex items-start gap-1.5 text-[12px] font-medium text-[var(--warning)]">
                      <AlertIcon className="mt-px h-3.5 w-3.5 shrink-0" />
                      <span>
                        {expense.needsResplitFor.join(", ")} didn&apos;t join, so {mine ? "you're" : `${nameOf(expense.paidBy)} is`} covering{" "}
                        {expense.needsResplitFor.length === 1 ? "their part" : "their parts"} for now.
                        {canModify ? " Edit to re-split." : ""}
                      </span>
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </CollapsibleCard>

      <Dialog
        open={editing !== null}
        onClose={() => setEditing(null)}
        title="Edit expense"
        description={
          editing && editing.paidBy !== meId
            ? `Paid by ${nameOf(editing.paidBy)}. Shares are recalculated and balances update on save.`
            : "Shares are recalculated and balances update on save."
        }
      >
        {editing && (
          <ExpenseForm
            members={splitMembers}
            // Guests this expense used may since have been archived, and an
            // archived guest is no longer in the group's live list. Merging
            // them back in is what lets an old bill still open and save.
            guests={[
              ...groupGuests,
              ...editing.guests
                .filter((g) => !groupGuests.some((live) => live.id === g.guestId))
                .map((g) => ({
                  id: g.guestId,
                  name: g.name,
                  sponsorUserId: g.sponsorUserId,
                })),
            ]}
            meId={meId}
            onScanReceipt={onScanReceipt}
            submitLabel="Save changes"
            onCancel={() => setEditing(null)}
            initial={{
              description: editing.description,
              amountCents: editing.amountCents,
              paidBy: editing.paidBy,
              splitType: editing.splitType as "equal" | "exact" | "percentage",
              // Anyone who can't be in a split any more (they declined the
              // invite) drops out, so saving is the re-split.
              shares: editing.shares.filter((sh) => splitMembers.some((m) => m.id === sh.userId)),
              guests: editing.guests,
              itemization: editing.itemization,
            }}
            onSubmit={async (payload) => {
              await api(`/api/groups/${groupId}/expenses/${editing.id}`, {
                method: "PATCH",
                body: payload,
              });
              setEditing(null);
              onChanged();
            }}
          />
        )}
      </Dialog>

      <ConfirmDialog
        open={deleting !== null}
        onClose={() => {
          setDeleting(null);
          setError(null);
        }}
        onConfirm={confirmDelete}
        title="Delete this expense?"
        body={
          deleting
            ? `"${deleting.description}" for ${formatCents(deleting.amountCents)}${
                // An owner deleting someone else's record is told whose it is:
                // the name is the detail that makes the confirmation mean
                // something.
                deleting.paidBy === meId ? "" : `, paid by ${nameOf(deleting.paidBy)},`
              } will be removed and everyone's balance recalculated. This can't be undone.`
            : ""
        }
        confirmLabel="Delete expense"
        loading={busy}
        error={error}
      />
    </>
  );
}

function SettlementHistory({
  settlements,
  nameOf,
  meId,
}: {
  settlements: Settlement[];
  nameOf: (id: string) => string;
  meId: string;
}) {
  if (settlements.length === 0) return null;

  return (
    <CollapsibleCard
      title="Payments"
      description="Settlements in this group."
      storageKey="payments"
      defaultOpen={false}
      summary={
        settlements.length === 0
          ? "Nothing paid yet"
          : `${settlements.length} recorded`
      }
    >
      <ul className="divide-y divide-[var(--border)]">
        {settlements.map((s) => {
          const described = describeSettlement(s, { nameOf, meId });
          return (
            <li key={s.id} className="flex items-center gap-3 px-5 py-3">
              <div className="min-w-0 flex-1">
                <p className="truncate text-[14px]">
                  {s.fromUser === meId ? "You" : nameOf(s.fromUser)}
                  <ArrowRightIcon className="mx-1.5 inline h-3.5 w-3.5 text-[var(--text-faint)]" />
                  {s.toUser === meId ? "you" : nameOf(s.toUser)}
                </p>
                <p className="text-[12px] text-[var(--text-muted)]">
                  <time dateTime={s.createdAt}>
                    {new Date(s.createdAt).toLocaleDateString(undefined, {
                      month: "short",
                      day: "numeric",
                    })}
                  </time>
                  <span> · {described.label}</span>
                </p>
              </div>
              <span
                className={cx(
                  "tnum text-[14px] font-semibold",
                  // A payment that didn't happen reads as struck through, so
                  // it can't be mistaken for one that counts.
                  described.tone === "muted" && "text-[var(--text-faint)] line-through"
                )}
              >
                {formatCents(s.amountCents)}
              </span>
              {described.tone === "positive" && (
                <CheckIcon className="h-4 w-4 shrink-0 text-[var(--positive)]" aria-label="Counts as paid" />
              )}
            </li>
          );
        })}
      </ul>
    </CollapsibleCard>
  );
}

function MembersCard({
  readOnly = false,
  groupName,
  groupId,
  stripePayments,
  members,
  invitations,
  meId,
  createdBy,
  onChanged,
  onLeft,
}: {
  readOnly?: boolean;
  groupName: string;
  groupId: string;
  stripePayments: boolean;
  members: Member[];
  invitations: Invitation[];
  meId: string;
  createdBy: string;
  onChanged: () => void;
  onLeft: () => void;
}) {
  const [removing, setRemoving] = useState<Member | null>(null);
  const [removeBusy, setRemoveBusy] = useState(false);
  const [removeError, setRemoveError] = useState<string | null>(null);
  const [newOwnerId, setNewOwnerId] = useState("");
  const [newOwnerError, setNewOwnerError] = useState<string | undefined>();
  const [handingTo, setHandingTo] = useState<Member | null>(null);
  const [handBusy, setHandBusy] = useState(false);
  const [handError, setHandError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [inviteNote, setInviteNote] = useState<string | null>(null);
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [busyInvite, setBusyInvite] = useState<string | null>(null);

  const isOwner = createdBy === meId;
  const waiting = invitations.filter((i) => i.state === "invited");
  const lapsed = invitations.filter((i) => i.state === "didnt_join");

  async function cancelInvite(inv: Invitation) {
    setBusyInvite(inv.id);
    setInviteError(null);
    try {
      await api(`/api/invitations/${inv.id}`, { method: "DELETE" });
      setInviteNote(`Canceled the invite for ${inv.label}.`);
      onChanged();
    } catch (e) {
      setInviteError(e instanceof Error ? e.message : "Couldn't cancel that invite.");
    } finally {
      setBusyInvite(null);
    }
  }

  async function inviteAgain(inv: Invitation) {
    setBusyInvite(inv.id);
    setInviteError(null);
    try {
      const result = await api<InviteResult>(`/api/groups/${groupId}/invitations`, {
        method: "POST",
        body: { userIds: inv.friendId ? [inv.friendId] : [], emails: inv.email ? [inv.email] : [] },
      });
      setInviteNote(describeInviteResult(result));
      onChanged();
    } catch (e) {
      setInviteError(e instanceof Error ? e.message : "Couldn't send that invite.");
    } finally {
      setBusyInvite(null);
    }
  }

  // Leaving as the owner with others still here means naming who takes over.
  const leavingAsOwner = removing?.id === meId && isOwner && members.length > 1;
  const leavingLast = removing?.id === meId && members.length === 1;

  function closeRemove() {
    setRemoving(null);
    setRemoveError(null);
    setNewOwnerId("");
    setNewOwnerError(undefined);
  }

  async function confirmRemove() {
    if (!removing) return;
    if (leavingAsOwner && !newOwnerId) {
      setNewOwnerError("Pick who'll own the group.");
      return;
    }
    setRemoveBusy(true);
    setRemoveError(null);
    try {
      const res = await api<{ left: boolean }>(
        `/api/groups/${groupId}/members/${removing.id}`,
        { method: "DELETE", body: leavingAsOwner ? { newOwnerId } : undefined }
      );
      closeRemove();
      if (res.left) onLeft();
      else onChanged();
    } catch (e) {
      setRemoveError(e instanceof Error ? e.message : "Couldn't remove them.");
    } finally {
      setRemoveBusy(false);
    }
  }

  async function confirmHandOver() {
    if (!handingTo) return;
    setHandBusy(true);
    setHandError(null);
    try {
      await api(`/api/groups/${groupId}/owner`, { method: "POST", body: { userId: handingTo.id } });
      setInviteNote(`${handingTo.name} owns ${groupName} now.`);
      setHandingTo(null);
      onChanged();
    } catch (e) {
      setHandError(e instanceof Error ? e.message : "Couldn't hand it over.");
    } finally {
      setHandBusy(false);
    }
  }

  return (
    <>
      <CollapsibleCard
        className="h-fit"
        title="Members"
        description="Everyone splitting costs here."
        storageKey="members"
        defaultOpen={false}
        summary={`${members.length} ${members.length === 1 ? "person" : "people"}`}
      >
        {!readOnly && (
          <div className="border-b border-[var(--border)] p-4">
            <Button size="sm" className="h-11 w-full sm:h-9 sm:w-auto" onClick={() => { setInviteNote(null); setAdding(true); }}>
              <PlusIcon className="h-4 w-4" />
              Add people
            </Button>
          </div>
        )}
        <ul className="divide-y divide-[var(--border)]">
          {members.map((m) => {
            const self = m.id === meId;
            // You can always leave; only the owner can remove someone else.
            const canRemove = !readOnly && (self || isOwner);
            return (
              <li key={m.id} className="group/member flex items-center gap-3 px-5 py-3">
                <Avatar name={m.name} />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[14px] font-medium">
                    {m.name}
                    {self && (
                      <span className="ml-1.5 text-[12px] font-normal text-[var(--text-faint)]">
                        you
                      </span>
                    )}
                    {m.id === createdBy && (
                      <span className="ml-1.5 text-[12px] font-normal text-[var(--text-faint)]">
                        owner
                      </span>
                    )}
                  </p>
                  {/* basis-36 rather than a breakpoint: the badge drops to
                      its own line exactly when the email would otherwise be
                      squeezed to nothing, which depends on the card's width,
                      not the window's. */}
                  <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1">
                    <p className="min-w-0 flex-1 basis-36 truncate text-[12px] text-[var(--text-muted)]">
                      {m.email}
                    </p>
                    {stripePayments && m.stripeOnboardingStatus === "active" && (
                      <span className="shrink-0">
                        <Badge tone="positive">
                          <CheckIcon className="h-3 w-3" />
                          Can receive
                        </Badge>
                      </span>
                    )}
                  </div>
                </div>
                {!readOnly && isOwner && !self && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-10 shrink-0 px-2 text-[12px] sm:h-8"
                    aria-label={`Make ${m.name} the owner`}
                    onClick={() => setHandingTo(m)}
                  >
                    Make owner
                  </Button>
                )}
                {canRemove && (self || members.length > 1) && (
                  <IconButton
                    label={self ? "Leave this group" : `Remove ${m.name}`}
                    onClick={() => setRemoving(m)}
                    className="transition-opacity duration-150 focus-within:opacity-100 hover:text-[var(--negative)] [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover/member:opacity-100"
                  >
                    <XIcon className="h-4 w-4" />
                  </IconButton>
                )}
              </li>
            );
          })}
        </ul>

        {(waiting.length > 0 || lapsed.length > 0) && (
          <section aria-label="Invited" className="border-t border-[var(--border)]">
            <h3 className="eyebrow px-5 pt-3 text-[var(--text-muted)]">Invited</h3>
            <ul className="divide-y divide-[var(--border)]">
              {[...waiting, ...lapsed].map((inv) => {
                const canCancel = !readOnly && inv.state === "invited" && (isOwner || inv.inviterId === meId);
                return (
                  <li key={inv.id} className="flex items-center gap-3 px-5 py-3">
                    <Avatar name={inv.label} className="h-8 w-8 opacity-60" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[14px] font-medium text-[var(--text-muted)]">{inv.label}</p>
                      <p className="text-[12px] text-[var(--text-faint)]">
                        {inv.state === "invited" ? `Invited · ${timeAgo(inv.createdAt)}` : "Didn't join"}
                      </p>
                    </div>
                    {canCancel && (
                      <Button size="sm" variant="ghost" loading={busyInvite === inv.id} onClick={() => cancelInvite(inv)} aria-label={`Cancel the invite for ${inv.label}`}>
                        Cancel
                      </Button>
                    )}
                    {!readOnly && inv.state === "didnt_join" && (
                      <Button size="sm" variant="secondary" loading={busyInvite === inv.id} onClick={() => inviteAgain(inv)} aria-label={`Invite ${inv.label} again`}>
                        Invite again
                      </Button>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        )}
        <div aria-live="polite" className="px-5 empty:hidden">
          {inviteNote && <p className="pb-3 text-[13px] text-[var(--text-muted)]">{inviteNote}</p>}
        </div>
        {inviteError && (
          <div className="px-5 pb-3">
            <Alert>{inviteError}</Alert>
          </div>
        )}
      </CollapsibleCard>

      <AddPeopleSheet
        groupId={groupId}
        groupName={groupName}
        open={adding}
        onClose={() => setAdding(false)}
        onSent={(r) => {
          setAdding(false);
          setInviteNote(describeInviteResult(r));
          onChanged();
        }}
        onShareLink={() => {
          setAdding(false);
          setSharing(true);
        }}
      />
      {sharing && <InviteLinkDialog groupId={groupId} groupName={groupName} isOwner={isOwner} onClose={() => setSharing(false)} />}

      {leavingAsOwner ? (
        <Dialog open onClose={() => !removeBusy && closeRemove()} title="Leave this group?" description="You own it, so pick who takes over first.">
          <div className="flex flex-col gap-4 p-5">
            <p className="text-[14px] leading-relaxed text-[var(--text-muted)]">
              {"You'll lose access to this group's expenses and balances. You can only leave once you're settled up."}
            </p>
            {removeError && <Alert>{removeError}</Alert>}
            <Field label="New owner" error={newOwnerError} hint="They'll be able to rename the group, change how it settles up, manage the invite link and remove people." required>
              {({ id, describedBy, invalid }) => (
                <Select
                  id={id}
                  aria-describedby={describedBy}
                  aria-invalid={invalid || undefined}
                  value={newOwnerId}
                  onChange={(e) => {
                    setNewOwnerId(e.target.value);
                    setNewOwnerError(undefined);
                  }}
                >
                  <option value="">Choose someone</option>
                  {members
                    .filter((m) => m.id !== meId)
                    .map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name}
                      </option>
                    ))}
                </Select>
              )}
            </Field>
            <div className="flex justify-end gap-2">
              <Button variant="secondary" size="sm" className="h-11 sm:h-9" onClick={closeRemove} disabled={removeBusy}>
                Cancel
              </Button>
              <Button variant="danger" size="sm" className="h-11 sm:h-9" onClick={confirmRemove} loading={removeBusy}>
                Hand over and leave
              </Button>
            </div>
          </div>
        </Dialog>
      ) : (
        <ConfirmDialog
          open={removing !== null}
          onClose={closeRemove}
          onConfirm={confirmRemove}
          title={removing?.id === meId ? "Leave this group?" : "Remove this member?"}
          body={
            leavingLast
              ? "You're the last one here, so leaving archives the group. Its expenses are kept, but nobody will see it any more."
              : removing?.id === meId
                ? "You'll lose access to this group's expenses and balances. You can only leave once you're settled up."
                : `${removing?.name} will be removed from the group. This is only possible once they're settled up.`
          }
          confirmLabel={leavingLast ? "Leave and archive" : removing?.id === meId ? "Leave group" : "Remove member"}
          loading={removeBusy}
          error={removeError}
        />
      )}
      <ConfirmDialog
        open={handingTo !== null}
        onClose={() => {
          setHandingTo(null);
          setHandError(null);
        }}
        onConfirm={confirmHandOver}
        title={handingTo ? `Make ${handingTo.name} the owner?` : ""}
        body={
          handingTo
            ? `${handingTo.name.split(" ")[0]} will be able to rename the group, change how it settles up, manage the invite link, remove people, and archive or delete it. You'll be a regular member.`
            : ""
        }
        confirmLabel="Make owner"
        loading={handBusy}
        error={handError}
      />
    </>
  );
}

/**
 * Guests are people on the trip with no Squared account: a partner, a kid, a
 * friend who never signed up. They hold no balance of their own, because they
 * have no way to pay one. Their share of an expense is charged to whoever
 * covers them, which is why every guest must name a sponsor.
 */
function GuestsCard({
  readOnly = false,
  groupId,
  guests,
  members,
  meId,
  onChanged,
}: {
  readOnly?: boolean;
  groupId: string;
  guests: Guest[];
  members: Member[];
  meId: string;
  onChanged: () => void;
}) {
  const [name, setName] = useState("");
  const [sponsorUserId, setSponsorUserId] = useState(meId);
  const [fieldError, setFieldError] = useState<string | undefined>();
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [removing, setRemoving] = useState<Guest | null>(null);
  const [removeBusy, setRemoveBusy] = useState(false);
  const [removeError, setRemoveError] = useState<string | null>(null);

  async function addGuest(event: React.FormEvent) {
    event.preventDefault();
    setFormError(null);
    const value = name.trim();
    if (!value) {
      setFieldError("Give them a name.");
      return;
    }
    setFieldError(undefined);
    setSubmitting(true);
    try {
      await api(`/api/groups/${groupId}/guests`, {
        method: "POST",
        body: { name: value, sponsorUserId },
      });
      setName("");
      onChanged();
    } catch (e) {
      setFormError(e instanceof Error ? e.message : "Couldn't add that guest.");
    } finally {
      setSubmitting(false);
    }
  }

  async function confirmRemove() {
    if (!removing) return;
    setRemoveBusy(true);
    setRemoveError(null);
    try {
      await api(`/api/groups/${groupId}/guests/${removing.id}`, {
        method: "DELETE",
      });
      setRemoving(null);
      onChanged();
    } catch (e) {
      setRemoveError(
        e instanceof Error ? e.message : "Couldn't remove that guest."
      );
    } finally {
      setRemoveBusy(false);
    }
  }

  return (
    <CollapsibleCard
      title="Guests"
      description="People here without an account. Their share is paid by whoever covers them."
      storageKey="guests"
      summary={
        guests.length === 0
          ? "None yet"
          : guests.map((g) => g.name).join(", ")
      }
    >

      {guests.length === 0 ? (
        <EmptyState
          icon={<UsersIcon className="h-5 w-5" />}
          title="No guests yet"
          description="Add someone along for the trip who isn't on Squared, like a partner or a kid."
        />
      ) : (
        <ul className="divide-y divide-[var(--border)]">
          {guests.map((g) => (
            <li key={g.id} className="flex items-center gap-3 px-5 py-3">
              <Avatar name={g.name} className="h-8 w-8 shrink-0 text-[12px]" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-[14px] font-medium">{g.name}</p>
                <p className="truncate text-[12px] text-[var(--text-muted)]">
                  Covered by{" "}
                  {g.sponsorUserId === meId ? "you" : g.sponsorName}
                </p>
              </div>
              {!readOnly && (
                <IconButton
                  label={`Remove ${g.name}`}
                  onClick={() => setRemoving(g)}
                  className="hover:text-[var(--negative)]"
                >
                  <TrashIcon className="h-4 w-4" />
                </IconButton>
              )}
            </li>
          ))}
        </ul>
      )}

      {!readOnly && (
      <form
        onSubmit={addGuest}
        noValidate
        className="flex flex-col gap-3 border-t border-[var(--border)] p-5"
      >
        {formError && <Alert>{formError}</Alert>}
        <Field label="Name" error={fieldError}>
          {({ id, describedBy, invalid }) => (
            <Input
              id={id}
              aria-describedby={describedBy}
              placeholder="Sara"
              maxLength={80}
              value={name}
              invalid={invalid}
              onChange={(e) => {
                setName(e.target.value);
                if (fieldError) setFieldError(undefined);
              }}
            />
          )}
        </Field>
        <Field label="Covered by">
          {({ id }) => (
            <Select
              id={id}
              value={sponsorUserId}
              onChange={(e) => setSponsorUserId(e.target.value)}
            >
              {members.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.id === meId ? "You" : m.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Button type="submit" variant="secondary" loading={submitting}>
          Add guest
        </Button>
      </form>
      )}

      <ConfirmDialog
        open={removing !== null}
        onClose={() => {
          setRemoving(null);
          setRemoveError(null);
        }}
        onConfirm={confirmRemove}
        title="Remove this guest?"
        body={
          removing
            ? `${removing.name} will stop appearing when you add an expense. Expenses they were already part of keep their record exactly as it is.`
            : ""
        }
        confirmLabel="Remove guest"
        loading={removeBusy}
        error={removeError}
      />
    </CollapsibleCard>
  );
}

function AddExpenseCard({
  invitees = [],
  groupId,
  members,
  guests,
  meId,
  onChanged,
  onScanReceipt,
}: {
  invitees?: FormMember[];
  groupId: string;
  members: Member[];
  guests: Guest[];
  meId: string;
  onChanged: () => void;
  onScanReceipt?: (photo: Blob) => Promise<ScannedReceipt>;
}) {
  const splitMembers: FormMember[] = [...members.map((m) => ({ id: m.id, name: m.name })), ...invitees];
  const [saved, setSaved] = useState<string | null>(null);

  return (
    <Card>
      <CardHeader title="Add an expense" description="Balances update the moment you save." />
      {saved && (
        <div className="mx-5 mt-5 flex items-center gap-2 rounded-lg border border-[var(--positive)]/25 bg-[var(--positive-subtle)] px-3 py-2 text-[13px] text-[var(--positive)]">
          <CheckIcon className="h-4 w-4 shrink-0" />
          Added &ldquo;{saved}&rdquo; and updated balances.
        </div>
      )}
      <ExpenseForm
        members={splitMembers}
        guests={guests}
        meId={meId}
        onScanReceipt={onScanReceipt}
        submitLabel="Add expense"
        onSubmit={async (payload) => {
          await api(`/api/groups/${groupId}/expenses`, { method: "POST", body: payload });
          onChanged();
          setSaved(payload.description);
          setTimeout(() => setSaved(null), 3000);
        }}
      />
    </Card>
  );
}

function hasAnyApp(member: Member | undefined) {
  const apps = member?.availableApps;
  return Boolean(apps && (apps.venmo || apps.cashapp || apps.zelle));
}

/**
 * In a payment-app group, someone with no way to be paid holds everyone up,
 * so they're asked once per group. Dismissing it is remembered on this
 * device; adding a handle makes it go away for good.
 */
function AddHandlesBanner({ groupId, groupName, show }: { groupId: string; groupName: string; show: boolean }) {
  const key = `squared-handles-banner-dismissed:${groupId}`;
  // Read through useSyncExternalStore so the server render (treated as
  // dismissed) and the first client render agree, and the banner never
  // flashes in and back out.
  const dismissed = useSyncExternalStore(
    (onChange) => {
      window.addEventListener("storage", onChange);
      window.addEventListener("squared-banner", onChange);
      return () => {
        window.removeEventListener("storage", onChange);
        window.removeEventListener("squared-banner", onChange);
      };
    },
    () => {
      try {
        return localStorage.getItem(key) === "1";
      } catch {
        return false;
      }
    },
    () => true
  );
  if (!show || dismissed) return null;
  return (
    <div className="flex items-start gap-3 rounded-xl border border-[var(--brand)]/25 bg-[var(--brand-subtle)] px-4 py-3">
      <p className="min-w-0 flex-1 text-[14px] leading-relaxed">
        Add your Venmo, Cash App or Zelle so people in {groupName} can pay you.{" "}
        <Link
          href={`/account?return=${encodeURIComponent(`/groups/${groupId}`)}`}
          className="font-medium text-[var(--brand)] underline underline-offset-2"
        >
          Add how you get paid
        </Link>
      </p>
      <IconButton
        label="Dismiss"
        onClick={() => {
          try {
            localStorage.setItem(key, "1");
          } catch {
            // Private mode: it just comes back next visit.
          }
          window.dispatchEvent(new Event("squared-banner"));
        }}
      >
        <XIcon className="h-4 w-4" />
      </IconButton>
    </div>
  );
}

/** The owner's control for how the group settles up. */
function SettleOptionsButton({
  groupId,
  current,
  stripeAvailable,
  onSaved,
}: {
  groupId: string;
  current: SettlementOption[];
  stripeAvailable: boolean;
  onSaved: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState<SettlementOption[]>(current);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  async function save() {
    setSaving(true);
    setError(null);
    try {
      await api(`/api/groups/${groupId}/settings`, { method: "PATCH", body: { settlementOptions: value } });
      setSaved(true);
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't save that.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <button
        type="button"
        onClick={() => {
          setValue(current);
          setSaved(false);
          setError(null);
          setOpen(true);
        }}
        className="inline-flex h-9 cursor-pointer items-center gap-2 rounded-lg px-3 text-[13px] font-medium text-[var(--on-masthead-muted)] ring-1 ring-white/15 transition-colors duration-150 hover:bg-white/10 hover:text-[var(--on-masthead)]"
      >
        <SettingsIcon className="h-4 w-4" />
        Settle-up options
      </button>
      <Dialog
        open={open}
        onClose={() => !saving && setOpen(false)}
        title="Settle-up options"
        description="Changes apply to new payments. Payments already waiting for confirmation aren't affected."
      >
        <div className="flex flex-col gap-4 p-5">
          <SettlementOptionsPicker value={value} onChange={(v) => { setValue(v); setSaved(false); }} stripeAvailable={stripeAvailable} />
          {error && <Alert>{error}</Alert>}
          {saved && (
            <p role="status" className="rounded-lg bg-[var(--positive-subtle)] px-3 py-2 text-[13px] text-[var(--positive)]">
              Saved. Payments already waiting for confirmation aren&apos;t affected.
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button variant="secondary" size="sm" className="h-11 sm:h-9" onClick={() => setOpen(false)} disabled={saving}>
              {saved ? "Close" : "Cancel"}
            </Button>
            <Button size="sm" className="h-11 sm:h-9" loading={saving} onClick={save}>
              Save
            </Button>
          </div>
        </div>
      </Dialog>
    </>
  );
}

/**
 * Why the group can't be archived or deleted yet, worked out from what the
 * page already shows, so the dialog can say so before anyone clicks. The
 * server checks again under the group's lock; this is only for the message.
 */
function closeBlocker(
  balances: { userId: string; netCents: number }[],
  settlements: { status: string }[],
  meId: string
): string | null {
  if (settlements.some((s) => ["pending", "processing", "awaiting_confirmation"].includes(s.status))) {
    return "A payment is still in progress. Once it's confirmed or canceled, you can archive or delete the group.";
  }
  if (balances.some((b) => b.netCents !== 0)) {
    const mine = balances.find((b) => b.userId === meId)?.netCents ?? 0;
    return mine < 0
      ? "You still owe money in this group. Everyone has to be settled up first."
      : "Not everyone is settled up yet. Everyone has to be settled up first.";
  }
  return null;
}

function LifecycleButton({
  groupId,
  groupName,
  archived,
  blocker,
  onArchived,
  onDeleted,
}: {
  groupId: string;
  groupName: string;
  archived: boolean;
  blocker: string | null;
  onArchived: () => void;
  onDeleted: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<"archive" | "delete" | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function run(action: "archive" | "delete") {
    setBusy(action);
    setError(null);
    try {
      if (action === "archive") {
        await api(`/api/groups/${groupId}/archive`, { method: "POST", body: { action: "archive" } });
        setOpen(false);
        onArchived();
      } else {
        await api(`/api/groups/${groupId}`, { method: "DELETE" });
        setOpen(false);
        onDeleted();
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't do that.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      <button
        type="button"
        onClick={() => {
          setError(null);
          setOpen(true);
        }}
        className="inline-flex h-9 cursor-pointer items-center gap-2 rounded-lg px-3 text-[13px] font-medium text-[var(--on-masthead-muted)] ring-1 ring-white/15 transition-colors duration-150 hover:bg-white/10 hover:text-[var(--on-masthead)]"
      >
        <TrashIcon className="h-4 w-4" />
        {archived ? "Delete group" : "Archive or delete"}
      </button>
      <Dialog
        open={open}
        onClose={() => busy === null && setOpen(false)}
        title={archived ? `Delete ${groupName}?` : `Archive or delete ${groupName}?`}
      >
        <div className="flex flex-col gap-4 p-5">
          {!archived && (
            <p className="text-[14px] leading-relaxed text-[var(--text-muted)]">
              <span className="font-medium text-[var(--text)]">Move to archive</span> keeps the group and its history
              for everyone to look back on, under Archived. Nothing can be added or changed, and you can restore it
              any time.
            </p>
          )}
          <p className="text-[14px] leading-relaxed text-[var(--text-muted)]">
            <span className="font-medium text-[var(--text)]">Delete</span> removes the group for everyone in it. This
            can&apos;t be undone.
          </p>
          {blocker && <Alert tone="warning">{blocker}</Alert>}
          {error && <Alert>{error}</Alert>}
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button variant="secondary" size="sm" className="h-11 sm:h-9" onClick={() => setOpen(false)} disabled={busy !== null}>
              Cancel
            </Button>
            {!archived && (
              <Button
                variant="secondary"
                size="sm"
                className="h-11 sm:h-9"
                disabled={blocker !== null || busy !== null}
                loading={busy === "archive"}
                onClick={() => run("archive")}
              >
                Move to archive
              </Button>
            )}
            <Button
              variant="danger"
              size="sm"
              className="h-11 sm:h-9"
              disabled={blocker !== null || busy !== null}
              loading={busy === "delete"}
              onClick={() => run("delete")}
            >
              Confirm delete
            </Button>
          </div>
        </div>
      </Dialog>
    </>
  );
}

function ArchivedBanner({
  groupId,
  archivedAt,
  isCreator,
  onRestored,
}: {
  groupId: string;
  archivedAt: string;
  isCreator: boolean;
  onRestored: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const when = new Date(archivedAt).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
  return (
    <section
      aria-label="Archived group"
      className="flex flex-wrap items-center gap-3 rounded-xl border border-[var(--border-strong)] bg-[var(--surface-subtle)] px-4 py-3"
    >
      <p className="min-w-0 flex-1 text-[14px] leading-relaxed">
        <span className="font-medium">Archived {when}.</span>{" "}
        <span className="text-[var(--text-muted)]">This group is read-only: kept for looking back on.</span>
      </p>
      {isCreator && (
        <Button
          variant="secondary"
          size="sm"
          className="h-11 w-full sm:h-9 sm:w-auto"
          loading={busy}
          onClick={async () => {
            setBusy(true);
            setError(null);
            try {
              await api(`/api/groups/${groupId}/archive`, { method: "POST", body: { action: "restore" } });
              onRestored();
            } catch (e) {
              setError(e instanceof Error ? e.message : "Couldn't restore it.");
            } finally {
              setBusy(false);
            }
          }}
        >
          Restore group
        </Button>
      )}
      {error && (
        <div className="w-full">
          <Alert>{error}</Alert>
        </div>
      )}
    </section>
  );
}

/** Once, right after joining by link; the ?joined=1 that triggered it is removed from the address bar. */
function JoinedBanner({ groupName }: { groupName: string }) {
  useEffect(() => {
    const url = new URL(window.location.href);
    if (url.searchParams.has("joined")) {
      url.searchParams.delete("joined");
      window.history.replaceState(null, "", url.pathname + url.search);
    }
  }, []);
  return (
    <p role="status" className="rounded-xl border border-[var(--positive)]/25 bg-[var(--positive-subtle)] px-4 py-3 text-[14px] font-medium text-[var(--positive)]">
      You joined {groupName}.
    </p>
  );
}
