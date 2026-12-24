"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppShell } from "@/components/app-shell";
import { PlusIcon, UsersIcon } from "@/components/icons";
import { NavArrow } from "@/components/nav-arrow";
import { Alert, Avatar, Badge, Button, Card, CardHeader, ConfirmDialog, Dialog, EmptyState, Field, Input, cx } from "@/components/ui";
import { api } from "@/lib/client";
import { timeAgo } from "@/lib/format";
import { isEmail } from "@/lib/social";
import type { Features } from "@/server/group-data";
import { InvitesCard } from "../invites-card";

type Friend = { id: string; name: string; email: string; hidden: boolean; groupsTogether: number };
type Blocked = { id: string; name: string };
type Received = {
  friendRequests: { id: string; userId: string; name: string; email: string; createdAt: string }[];
  groupInvites: Parameters<typeof InvitesCard>[0]["invites"];
};
type Sent = {
  friendRequests: { id: string; email: string; createdAt: string }[];
  groupInvites: { id: string; groupId: string; groupName: string; label: string; createdAt: string }[];
};
export type FriendsData = { friends: Friend[]; blocked: Blocked[]; received: Received; sent: Sent };
type Tab = "friends" | "pending";

const UNDO_MS = 5000;

/**
 * An action that can be undone for five seconds: the row goes at once, and
 * the request is only sent when the time's up, or when the page goes away
 * (with keepalive, so leaving doesn't cancel it). Undo just forgets it.
 */
function useUndoable(onSent: () => void) {
  const [waiting, setWaiting] = useState<{ key: string; message: string; method: string; url: string; timer: ReturnType<typeof setTimeout> } | null>(null);
  const ref = useRef(waiting);
  useEffect(() => {
    ref.current = waiting;
  }, [waiting]);
  useEffect(
    () => () => {
      const w = ref.current;
      if (w) {
        clearTimeout(w.timer);
        void fetch(w.url, { method: w.method, keepalive: true });
      }
    },
    []
  );
  const send = useCallback(
    async (w: { key: string; method: string; url: string; timer: ReturnType<typeof setTimeout> }) => {
      clearTimeout(w.timer);
      if (ref.current?.key === w.key) ref.current = null;
      setWaiting((cur) => (cur?.key === w.key ? null : cur));
      try {
        await api(w.url, { method: w.method });
      } catch {
        // Already gone; the reload shows where things stand.
      }
      onSent();
    },
    [onSent]
  );
  const schedule = (key: string, message: string, method: string, url: string) => {
    // Only one at a time: a second action sends the first straight away.
    if (ref.current) void send(ref.current);
    const entry = { key, message, method, url, timer: setTimeout(() => void send(entry), UNDO_MS) };
    ref.current = entry;
    setWaiting(entry);
  };
  const undo = () => {
    if (!ref.current) return;
    clearTimeout(ref.current.timer);
    ref.current = null;
    setWaiting(null);
  };
  return { waiting, schedule, undo };
}

/** "In 2 groups together" */
export function togetherLine(n: number) {
  if (n === 0) return "No groups together right now";
  return n === 1 ? "In 1 group together" : `In ${n} groups together`;
}

export function FriendsView({
  me,
  features,
  initial,
  initialTab = "friends",
}: {
  me: { name: string; email: string; waiting?: number };
  features: Features;
  initial: FriendsData;
  initialTab?: Tab;
}) {
  const router = useRouter();
  const [data, setData] = useState(initial);
  const [tab, setTab] = useState<Tab>(initialTab);
  const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<Friend | null>(null);
  const [blocking, setBlocking] = useState<{ id: string; name: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      const [{ friends, blocked }, pending] = await Promise.all([
        api<{ friends: Friend[]; blocked: Blocked[] }>("/api/friends"),
        api<{ received: Received; sent: Sent }>("/api/friends/pending"),
      ]);
      setData({ friends, blocked, received: pending.received, sent: pending.sent });
      // The header's badge is rendered on the server.
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't refresh.");
    }
  }, [router]);
  const undoable = useUndoable(reload);
  const gone = (key: string) => undoable.waiting?.key === key;

  async function act(fn: () => Promise<unknown>, done: string) {
    setBusy(true);
    setError(null);
    try {
      await fn();
      setNote(done);
      await reload();
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : "That didn't work. Try again.");
      return false;
    } finally {
      setBusy(false);
    }
  }

  const friends = data.friends.filter((f) => !gone(`friend:${f.id}`));
  const received = {
    friendRequests: data.received.friendRequests.filter((r) => !gone(`decline:${r.id}`)),
    groupInvites: data.received.groupInvites,
  };
  const sentRequests = data.sent.friendRequests.filter((r) => !gone(`cancel:${r.id}`));
  const sentInvites = data.sent.groupInvites.filter((i) => !gone(`uninvite:${i.id}`));
  const waitingOnMe = received.friendRequests.length + received.groupInvites.length;

  const tabs: { id: Tab; label: string }[] = [
    { id: "friends", label: `Friends (${friends.length})` },
    { id: "pending", label: waitingOnMe > 0 ? `Pending (${waitingOnMe})` : "Pending" },
  ];

  return (
    <AppShell
      user={{ ...me, waiting: waitingOnMe }}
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
          <h1 className="mt-3 text-[28px] font-semibold leading-tight tracking-tight sm:text-[32px]">Friends</h1>
          <p className="mt-1.5 max-w-lg text-[14px] leading-relaxed text-[var(--on-masthead-muted)]">
            {"People you've split with, and people you've added. Only you see this list."}
          </p>
        </div>
      }
    >
      <div className="animate-in mx-auto max-w-2xl">
        <div role="tablist" aria-label="Friends or pending" className="mb-4 flex gap-1 border-b border-[var(--border)]">
          {tabs.map((t) => (
            <button
              key={t.id}
              role="tab"
              id={`tab-${t.id}`}
              aria-selected={tab === t.id}
              aria-controls={`panel-${t.id}`}
              tabIndex={tab === t.id ? 0 : -1}
              onClick={() => setTab(t.id)}
              onKeyDown={(e) => {
                if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
                  const next = tab === "friends" ? "pending" : "friends";
                  setTab(next);
                  document.getElementById(`tab-${next}`)?.focus();
                }
              }}
              className={cx(
                "-mb-px min-h-11 cursor-pointer border-b-2 px-3 text-[14px] font-medium transition-colors duration-150",
                tab === t.id ? "border-[var(--brand)] text-[var(--text)]" : "border-transparent text-[var(--text-muted)] hover:text-[var(--text)]"
              )}
            >
              {t.label}
            </button>
          ))}
        </div>

        {error && (
          <div className="mb-4">
            <Alert>{error}</Alert>
          </div>
        )}
        <p aria-live="polite" className={cx("text-[13px] text-[var(--text-muted)]", note && "mb-4")}>
          {note}
        </p>

        {tab === "friends" ? (
          <div id="panel-friends" role="tabpanel" aria-labelledby="tab-friends" className="flex flex-col gap-6">
            <Card>
              <CardHeader
                title="Friends"
                description="Anyone you share a group with, and anyone who accepted your request."
                action={
                  <Button size="sm" className="h-11 shrink-0 sm:h-9" onClick={() => setAdding(true)}>
                    <PlusIcon className="h-4 w-4" />
                    Add friend
                  </Button>
                }
              />
              {friends.length === 0 ? (
                <EmptyState
                  icon={<UsersIcon className="h-5 w-5" />}
                  title="No friends yet"
                  description="People you share a group with show up here. You can also add someone by email."
                />
              ) : (
                <ul className="divide-y divide-[var(--border)]">
                  {friends.map((f) => (
                    <li key={f.id} className="px-5 py-3">
                      <div className="flex items-center gap-3">
                        <Avatar name={f.name} />
                        <div className="min-w-0 flex-1">
                          <p className="flex flex-wrap items-center gap-x-2 text-[15px] font-medium">
                            <span className="truncate">{f.name}</span>
                            {f.hidden && <Badge>Hidden from suggestions</Badge>}
                          </p>
                          <p className="truncate text-[13px] text-[var(--text-muted)]">{f.email}</p>
                          <p className="text-[12px] text-[var(--text-faint)]">{togetherLine(f.groupsTogether)}</p>
                        </div>
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-11 shrink-0 sm:h-9"
                          aria-expanded={open === f.id}
                          aria-controls={`actions-${f.id}`}
                          aria-label={`Options for ${f.name}`}
                          onClick={() => setOpen(open === f.id ? null : f.id)}
                        >
                          Options
                        </Button>
                      </div>
                      {open === f.id && (
                        <div id={`actions-${f.id}`} className="mt-3 flex flex-wrap gap-2 sm:pl-11">
                          <Link
                            href={`/?with=${f.id}`}
                            className="inline-flex h-11 items-center rounded-lg bg-[var(--brand)] px-3 text-[13px] font-medium text-[var(--on-brand)] sm:h-9"
                          >
                            Start a group with {f.name.split(/\s+/)[0]}
                          </Link>
                          <Button
                            variant="secondary"
                            size="sm"
                            className="h-11 sm:h-9"
                            disabled={busy}
                            onClick={() =>
                              act(
                                () => api(`/api/friends/${f.id}`, { method: "PATCH", body: { hiddenFromSuggestions: !f.hidden } }),
                                f.hidden ? `${f.name} shows in suggestions again.` : `${f.name} won't be suggested. They're still your friend.`
                              )
                            }
                          >
                            {f.hidden ? "Show in suggestions" : "Hide from suggestions"}
                          </Button>
                          <Button variant="secondary" size="sm" className="h-11 sm:h-9" onClick={() => setRemoving(f)}>
                            Remove friend
                          </Button>
                          <Button variant="secondary" size="sm" className="h-11 text-[var(--negative)] sm:h-9" onClick={() => setBlocking(f)}>
                            Block
                          </Button>
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              <UndoBar waiting={undoable.waiting} onUndo={undoable.undo} />
            </Card>

            {data.blocked.length > 0 && (
              <Card>
                <CardHeader title={`Blocked (${data.blocked.length})`} description="They can't invite you or send you requests, and they don't know." />
                <ul className="divide-y divide-[var(--border)]">
                  {data.blocked.map((b) => (
                    <li key={b.id} className="flex items-center gap-3 px-5 py-3">
                      <Avatar name={b.name} className="h-8 w-8 opacity-60" />
                      <p className="min-w-0 flex-1 truncate text-[14px]">{b.name}</p>
                      <Button
                        variant="secondary"
                        size="sm"
                        className="h-11 sm:h-9"
                        disabled={busy}
                        aria-label={`Unblock ${b.name}`}
                        onClick={() => act(() => api(`/api/blocks/${b.id}`, { method: "DELETE" }), `Unblocked ${b.name}.`)}
                      >
                        Unblock
                      </Button>
                    </li>
                  ))}
                </ul>
              </Card>
            )}
          </div>
        ) : (
          <div id="panel-pending" role="tabpanel" aria-labelledby="tab-pending" className="flex flex-col gap-6">
            {received.friendRequests.length > 0 && (
              <Card>
                <CardHeader
                  title={received.friendRequests.length === 1 ? "1 friend request" : `${received.friendRequests.length} friend requests`}
                  description="People who'd like to add you."
                />
                <ul className="divide-y divide-[var(--border)]">
                  {received.friendRequests.map((r) => (
                    <li key={r.id} className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center">
                      <div className="flex min-w-0 flex-1 items-center gap-3">
                        <Avatar name={r.name} />
                        <div className="min-w-0">
                          <p className="truncate text-[15px] font-medium">{r.name}</p>
                          <p className="truncate text-[13px] text-[var(--text-muted)]">{r.email}</p>
                          <p className="text-[12px] text-[var(--text-faint)]">Wants to be friends · {timeAgo(r.createdAt)}</p>
                        </div>
                      </div>
                      <div className="flex flex-wrap gap-2 sm:shrink-0">
                        <Button
                          variant="ghost"
                          className="flex-1 sm:flex-none"
                          aria-label={`Block ${r.name}`}
                          onClick={() => setBlocking({ id: r.userId, name: r.name })}
                        >
                          Block
                        </Button>
                        <Button
                          variant="secondary"
                          className="flex-1 sm:flex-none"
                          aria-label={`Decline ${r.name}'s request`}
                          onClick={() => undoable.schedule(`decline:${r.id}`, `Declined ${r.name}'s request.`, "POST", `/api/friends/requests/${r.id}/decline`)}
                        >
                          Decline
                        </Button>
                        <Button
                          className="flex-1 sm:flex-none"
                          disabled={busy}
                          aria-label={`Accept ${r.name}'s request`}
                          onClick={() => act(() => api(`/api/friends/requests/${r.id}/accept`, { method: "POST" }), `You and ${r.name} are friends now.`)}
                        >
                          Accept
                        </Button>
                      </div>
                    </li>
                  ))}
                </ul>
              </Card>
            )}

            <InvitesCard invites={received.groupInvites} onChanged={reload} className="" />

            {waitingOnMe === 0 && sentRequests.length === 0 && sentInvites.length === 0 && (
              <Card>
                <EmptyState
                  icon={<UsersIcon className="h-5 w-5" />}
                  title="Nothing waiting"
                  description="Friend requests and group invites, to you and from you, show up here."
                />
              </Card>
            )}

            {(sentRequests.length > 0 || sentInvites.length > 0) && (
              <Card>
                <CardHeader title="Sent" description="Waiting on someone else." />
                <ul className="divide-y divide-[var(--border)]">
                  {sentRequests.map((r) => (
                    <li key={r.id} className="flex items-center gap-3 px-5 py-3">
                      <Avatar name={r.email} className="h-8 w-8 opacity-60" />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[14px] font-medium">{r.email}</p>
                        <p className="text-[12px] text-[var(--text-faint)]">Friend request · Sent {timeAgo(r.createdAt)}</p>
                      </div>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-11 shrink-0 sm:h-9"
                        aria-label={`Cancel the friend request to ${r.email}`}
                        onClick={() => undoable.schedule(`cancel:${r.id}`, `Canceled the request to ${r.email}.`, "DELETE", `/api/friends/requests/${r.id}`)}
                      >
                        Cancel
                      </Button>
                    </li>
                  ))}
                  {sentInvites.map((i) => (
                    <li key={i.id} className="flex items-center gap-3 px-5 py-3">
                      <Avatar name={i.label} className="h-8 w-8 opacity-60" />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[14px] font-medium">{i.label}</p>
                        <p className="truncate text-[12px] text-[var(--text-faint)]">
                          Invited to{" "}
                          <Link href={`/groups/${i.groupId}`} className="underline underline-offset-2">
                            {i.groupName}
                          </Link>{" "}
                          · {timeAgo(i.createdAt)}
                        </p>
                      </div>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-11 shrink-0 sm:h-9"
                        aria-label={`Cancel the invite for ${i.label} to ${i.groupName}`}
                        onClick={() => undoable.schedule(`uninvite:${i.id}`, `Canceled the invite for ${i.label}.`, "DELETE", `/api/invitations/${i.id}`)}
                      >
                        Cancel
                      </Button>
                    </li>
                  ))}
                </ul>
              </Card>
            )}
            <UndoBar waiting={undoable.waiting} onUndo={undoable.undo} floating />
          </div>
        )}
      </div>

      <AddFriendDialog
        open={adding}
        onClose={() => setAdding(false)}
        onSent={(email) => {
          setNote(`Request sent to ${email}. If they're on Squared, they'll see it.`);
          void reload();
        }}
      />
      <ConfirmDialog
        open={removing !== null}
        onClose={() => setRemoving(null)}
        title={removing ? `Remove ${removing.name} from your friends?` : ""}
        body={removing ? `You'll stay in your shared groups. ${removing.name.split(/\s+/)[0]} won't be notified.` : ""}
        confirmLabel="Remove"
        onConfirm={() => {
          if (!removing) return;
          undoable.schedule(`friend:${removing.id}`, `Removed ${removing.name}.`, "DELETE", `/api/friends/${removing.id}`);
          setOpen(null);
          setRemoving(null);
        }}
      />
      <ConfirmDialog
        open={blocking !== null}
        onClose={() => setBlocking(null)}
        title={blocking ? `Block ${blocking.name}?` : ""}
        body={
          blocking
            ? `${blocking.name.split(/\s+/)[0]} won't be told. They can't invite you to groups or send you friend requests, and neither of you will be suggested to the other. Groups you already share stay as they are, so money in them can still be settled.`
            : ""
        }
        confirmLabel="Block"
        loading={busy}
        onConfirm={async () => {
          if (!blocking) return;
          const ok = await act(() => api("/api/blocks", { method: "POST", body: { userId: blocking.id } }), `Blocked ${blocking.name}.`);
          if (ok) {
            setOpen(null);
            setBlocking(null);
          }
        }}
      />
    </AppShell>
  );
}

function UndoBar({
  waiting,
  onUndo,
  floating = false,
}: {
  waiting: { message: string } | null;
  onUndo: () => void;
  floating?: boolean;
}) {
  return (
    <div aria-live="polite">
      {waiting && (
        <div
          className={cx(
            "flex items-center justify-between gap-3 px-5 py-3 text-[13px]",
            floating ? "rounded-xl border border-[var(--border)] bg-[var(--surface)] shadow-[var(--shadow-sm)]" : "border-t border-[var(--border)]"
          )}
        >
          <span className="min-w-0 truncate text-[var(--text-muted)]">{waiting.message}</span>
          <Button size="sm" variant="ghost" onClick={onUndo}>
            Undo
          </Button>
        </div>
      )}
    </div>
  );
}

/**
 * Add a friend by email. The answer is the same whether or not the address
 * has an account, so the dialog says the same thing either way.
 */
function AddFriendDialog({ open, onClose, onSent }: { open: boolean; onClose: () => void; onSent: (email: string) => void }) {
  const [email, setEmail] = useState("");
  const [fieldError, setFieldError] = useState<string | undefined>();
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!isEmail(email)) {
      setFieldError("Enter their email address, like name@example.com.");
      return;
    }
    setSending(true);
    try {
      await api("/api/friends/requests", { method: "POST", body: { email: email.trim() } });
      onSent(email.trim().toLowerCase());
      setEmail("");
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't send that. Try again.");
    } finally {
      setSending(false);
    }
  }

  return (
    <Dialog open={open} onClose={() => !sending && onClose()} title="Add a friend" description="They'll see your request in Squared if they have an account with this email.">
      <form onSubmit={submit} noValidate className="flex flex-col gap-4 p-5">
        {error && <Alert>{error}</Alert>}
        <Field label="Their email" error={fieldError} required>
          {({ id, describedBy, invalid }) => (
            <Input
              id={id}
              type="email"
              inputMode="email"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              aria-describedby={describedBy}
              invalid={invalid}
              placeholder="name@example.com"
              value={email}
              onChange={(e) => {
                setEmail(e.target.value);
                if (fieldError) setFieldError(undefined);
              }}
            />
          )}
        </Field>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" className="h-11 sm:h-9" size="sm" onClick={onClose} disabled={sending}>
            Cancel
          </Button>
          <Button type="submit" className="h-11 sm:h-9" size="sm" loading={sending}>
            Send request
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
