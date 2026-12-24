"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "@/lib/client";
import { isEmail, normalizeEmail, splitEmails } from "@/lib/social";
import { CheckIcon, XIcon } from "./icons";
import { Alert, Avatar, Button, Dialog, cx } from "./ui";

type Person = { id: string; name: string; email: string; hidden: boolean; status: "member" | "invited" | null };
type PastGroup = { id: string; name: string; emoji: string | null; people: Person[] };
type Suggestions = { pastGroups: PastGroup[]; recent: Person[]; all: Person[] };
type Pick = { key: string; label: string; kind: "user"; id: string } | { key: string; label: string; kind: "email"; email: string };

export type InviteResult = { sent: number; alreadyInGroup: number; alreadyInvited: number };

/** "Invites sent to 3 people · 1 already in group" */
export function describeInviteResult(r: InviteResult): string {
  const parts = [];
  if (r.sent) parts.push(`${r.sent === 1 ? "Invite sent to 1 person" : `Invites sent to ${r.sent} people`}`);
  if (r.alreadyInGroup) parts.push(`${r.alreadyInGroup} already in group`);
  if (r.alreadyInvited) parts.push(`${r.alreadyInvited} already invited`);
  return parts.join(" · ") || "Nobody new to invite.";
}

/**
 * Add people to a group: friends from past groups in one tap, recent and all
 * friends, or any email typed or pasted. Nobody is added until they accept;
 * this sends invites they'll see in the app. Only ever lists this person's
 * own friends, so it can't be used to find anyone else.
 */
export function AddPeopleSheet({
  groupId,
  groupName,
  open,
  onClose,
  onSent,
  onShareLink,
  dismissLabel = "Cancel",
  preselect = [],
}: {
  groupId: string;
  groupName: string;
  open: boolean;
  onClose: () => void;
  onSent: (result: InviteResult) => void;
  onShareLink?: () => void;
  dismissLabel?: string;
  /** Friend ids to start with ticked ("Start a group with…"). Anyone not a friend is ignored. */
  preselect?: string[];
}) {
  const [data, setData] = useState<Suggestions | null>(null);
  const [query, setQuery] = useState("");
  const [picks, setPicks] = useState<Pick[]>([]);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    api<Suggestions>(`/api/friends/suggestions?groupId=${groupId}`)
      .then((d) => {
        if (cancelled) return;
        setData(d);
        const start = d.all.filter((f) => preselect.includes(f.id) && !f.status);
        if (start.length) setPicks((prev) => [...prev, ...start.filter((f) => !prev.some((x) => x.key === f.id)).map((f) => ({ key: f.id, label: f.name, kind: "user" as const, id: f.id }))]);
      })
      .catch((e) => !cancelled && setError(e instanceof Error ? e.message : "Couldn't load your friends."));
    return () => {
      cancelled = true;
    };
    // preselect is read once, when the sheet opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, groupId]);

  const picked = (key: string) => picks.some((p) => p.key === key);
  const pickUser = (p: Person) => {
    if (p.status) return;
    setPicks((prev) => (prev.some((x) => x.key === p.id) ? prev.filter((x) => x.key !== p.id) : [...prev, { key: p.id, label: p.name, kind: "user", id: p.id }]));
  };
  const addEmails = (emails: string[]) => {
    const friendByEmail = new Map((data?.all ?? []).map((f) => [f.email, f]));
    setPicks((prev) => {
      const next = [...prev];
      for (const e of emails) {
        const friend = friendByEmail.get(e);
        // A friend typed by address is picked as the friend.
        if (friend) {
          if (!friend.status && !next.some((x) => x.key === friend.id)) next.push({ key: friend.id, label: friend.name, kind: "user", id: friend.id });
        } else if (!next.some((x) => x.key === `email:${e}`)) {
          next.push({ key: `email:${e}`, label: e, kind: "email", email: e });
        }
      }
      return next;
    });
  };

  const q = query.trim().toLowerCase();
  const matches = useMemo(
    () => (q ? (data?.all ?? []).filter((f) => f.name.toLowerCase().includes(q) || f.email.toLowerCase().includes(q)) : []),
    [q, data]
  );
  const typedEmail = q && isEmail(query) && !(data?.all ?? []).some((f) => f.email === normalizeEmail(query)) ? normalizeEmail(query) : null;

  async function send() {
    setSending(true);
    setError(null);
    try {
      const result = await api<InviteResult>(`/api/groups/${groupId}/invitations`, {
        method: "POST",
        body: {
          userIds: picks.flatMap((p) => (p.kind === "user" ? [p.id] : [])),
          emails: picks.flatMap((p) => (p.kind === "email" ? [p.email] : [])),
        },
      });
      setPicks([]);
      setQuery("");
      onSent(result);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't send the invites.");
    } finally {
      setSending(false);
    }
  }

  const empty = data && data.all.length === 0 && data.pastGroups.length === 0;
  const count = picks.length;

  const row = (p: Person) => {
    const on = picked(p.id);
    return (
      <li key={p.id}>
        <label
          className={cx(
            "flex min-h-12 items-center gap-3 rounded-lg px-2 py-1.5",
            p.status ? "opacity-60" : "cursor-pointer hover:bg-[var(--surface-subtle)]"
          )}
        >
          <input type="checkbox" className="h-4 w-4 accent-[var(--brand)]" checked={on || Boolean(p.status)} disabled={Boolean(p.status)} onChange={() => pickUser(p)} />
          <Avatar name={p.name} className="h-8 w-8 text-[11px]" />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[14px] font-medium">{p.name}</span>
            <span className="block truncate text-[12px] text-[var(--text-muted)]">{p.email}</span>
          </span>
          {p.status && <span className="shrink-0 text-[12px] text-[var(--text-muted)]">{p.status === "member" ? "In group" : "Invited"}</span>}
        </label>
      </li>
    );
  };

  return (
    <Dialog open={open} onClose={() => !sending && onClose()} title={`Add people to ${groupName}`} description="They'll see an invite in Squared and join when they accept.">
      {/* The panel clips its overflow, so "sticky" would never stick: instead the
          sheet is capped below the screen height and only the list scrolls,
          keeping the search and the Send button in reach with any number of
          friends (engineering log 51). */}
      <div className="flex max-h-[calc(100dvh-9rem)] flex-col sm:max-h-[calc(100dvh-12rem)]">
        <div className="flex shrink-0 flex-col gap-2 border-b border-[var(--border)] bg-[var(--surface)] p-4">
          <input
            ref={searchRef}
            type="text"
            inputMode="email"
            autoComplete="off"
            aria-label="Search friends or enter an email"
            placeholder="Search friends or enter an email"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setNote(null);
            }}
            onPaste={(e) => {
              const text = e.clipboardData.getData("text");
              if (/[,;\s]/.test(text.trim()) && text.includes("@")) {
                e.preventDefault();
                const { emails, invalid } = splitEmails(text);
                addEmails(emails);
                setNote(invalid.length ? `Couldn't read: ${invalid.join(", ")}` : null);
              }
            }}
            onKeyDown={(e) => {
              if (e.key === "Backspace" && query === "" && picks.length) setPicks((p) => p.slice(0, -1));
              if (e.key === "Enter") {
                e.preventDefault();
                if (typedEmail) {
                  addEmails([typedEmail]);
                  setQuery("");
                } else if (matches.length === 1) {
                  pickUser(matches[0]);
                  setQuery("");
                }
              }
            }}
            className="h-11 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-[16px]"
          />
          {count > 0 && (
            <ul aria-label="Selected" className="flex flex-wrap gap-1.5">
              {picks.map((p) => (
                <li key={p.key}>
                  <button
                    type="button"
                    onClick={() => setPicks((prev) => prev.filter((x) => x.key !== p.key))}
                    className="inline-flex min-h-9 items-center gap-1.5 rounded-full bg-[var(--brand-subtle)] px-3 text-[13px] font-medium"
                    aria-label={`Remove ${p.label}`}
                  >
                    {p.label}
                    {p.kind === "email" && <span className="text-[11px] text-[var(--text-muted)]">new</span>}
                    <XIcon className="h-3.5 w-3.5" />
                  </button>
                </li>
              ))}
            </ul>
          )}
          <p aria-live="polite" className="sr-only">
            {count === 1 ? "1 person selected" : `${count} people selected`}
          </p>
          {note && <p className="text-[12px] text-[var(--warning)]">{note}</p>}
        </div>

        <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto overscroll-contain p-4">
          {!data && !error && (
            <div className="flex flex-col gap-2" aria-hidden="true">
              {[0, 1, 2].map((i) => (
                <div key={i} className="h-12 animate-pulse rounded-lg bg-[var(--surface-subtle)]" />
              ))}
            </div>
          )}

          {q ? (
            <ul className="flex flex-col">
              {typedEmail && (
                <li>
                  <button
                    type="button"
                    onClick={() => {
                      addEmails([typedEmail]);
                      setQuery("");
                      searchRef.current?.focus();
                    }}
                    className="flex min-h-12 w-full items-center gap-3 rounded-lg px-2 text-left text-[14px] hover:bg-[var(--surface-subtle)]"
                  >
                    Invite <span className="font-medium">{typedEmail}</span> by email
                  </button>
                </li>
              )}
              {matches.map(row)}
              {!typedEmail && matches.length === 0 && <li className="px-2 text-[13px] text-[var(--text-muted)]">No friends match. Type a full email to invite someone new.</li>}
            </ul>
          ) : (
            data && (
              <>
                {empty && (
                  <p className="text-[14px] leading-relaxed text-[var(--text-muted)]">
                    Once you&apos;ve split with people, they&apos;ll show up here for one-tap adding next time. For now, type their email or share the group&apos;s link.
                  </p>
                )}
                {data.pastGroups.length > 0 && (
                  <section aria-label="Start from a past group">
                    <h3 className="eyebrow mb-2 text-[var(--text-muted)]">Start from a past group</h3>
                    <ul className="-mx-4 flex snap-x gap-2 overflow-x-auto px-4 pb-1">
                      {data.pastGroups.map((g) => {
                        const open = g.people.filter((p) => !p.status);
                        const allIn = open.length > 0 && open.every((p) => picked(p.id));
                        return (
                          <li key={g.id} className="w-44 shrink-0 snap-start rounded-lg border border-[var(--border)] p-3">
                            <button type="button" className="w-full text-left" aria-expanded={expanded === g.id} onClick={() => setExpanded(expanded === g.id ? null : g.id)}>
                              <span className="block truncate text-[14px] font-medium">
                                {g.emoji ? `${g.emoji} ` : ""}
                                {g.name}
                              </span>
                              <span className="block text-[12px] text-[var(--text-muted)]">
                                {g.people.length} {g.people.length === 1 ? "person" : "people"}
                              </span>
                            </button>
                            <Button
                              size="sm"
                              variant={allIn ? "secondary" : "primary"}
                              className="mt-2 h-11 w-full sm:h-9"
                              disabled={allIn || open.length === 0}
                              onClick={() =>
                                setPicks((prev) => [
                                  ...prev,
                                  ...open.filter((p) => !prev.some((x) => x.key === p.id)).map((p) => ({ key: p.id, label: p.name, kind: "user" as const, id: p.id })),
                                ])
                              }
                            >
                              {allIn || open.length === 0 ? (
                                <>
                                  All added <CheckIcon className="h-3.5 w-3.5" />
                                </>
                              ) : (
                                "Add all"
                              )}
                            </Button>
                          </li>
                        );
                      })}
                    </ul>
                    {expanded && (
                      <ul className="mt-2 flex flex-col">{data.pastGroups.find((g) => g.id === expanded)?.people.map(row)}</ul>
                    )}
                  </section>
                )}
                {data.recent.length > 0 && (
                  <section aria-label="Recent">
                    <h3 className="eyebrow mb-1 text-[var(--text-muted)]">Recent</h3>
                    <ul className="flex flex-col">{data.recent.map(row)}</ul>
                  </section>
                )}
                {data.all.length > 0 && (
                  <section aria-label="All friends">
                    <h3 className="eyebrow mb-1 text-[var(--text-muted)]">All friends</h3>
                    <ul className="flex flex-col">{data.all.map(row)}</ul>
                  </section>
                )}
              </>
            )
          )}
          {error && <Alert>{error}</Alert>}
        </div>

        <div className="flex shrink-0 flex-col gap-2 border-t border-[var(--border)] bg-[var(--surface)] p-4">
          {onShareLink && (
            <button type="button" onClick={onShareLink} className="min-h-11 self-start text-[13px] font-medium text-[var(--brand)] underline underline-offset-2">
              Or share the group&apos;s invite link
            </button>
          )}
          <div className="flex gap-2">
            <Button variant="secondary" className="flex-1" onClick={onClose} disabled={sending}>
              {dismissLabel}
            </Button>
            <Button className="flex-1" disabled={count === 0} loading={sending} onClick={send}>
              {count === 0 ? "Send invites" : count === 1 ? "Send invite" : `Send ${count} invites`}
            </Button>
          </div>
        </div>
      </div>
    </Dialog>
  );
}
