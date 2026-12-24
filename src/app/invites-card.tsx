"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Alert, Avatar, Button, Card, CardHeader } from "@/components/ui";
import { api } from "@/lib/client";
import type { SettlementOption } from "@/lib/settlement-modes";
import type { Dashboard } from "@/server/group-data";

type Invite = Dashboard["invitations"][number];

const OPTION_LABEL: Record<SettlementOption, string> = {
  payment_app: "payment apps",
  trust: "cash or anything",
  ach: "bank transfer",
};

/** "Settles up by payment apps or bank transfer" */
export function settleLine(options: SettlementOption[]) {
  if (options.length === 0) return "Expenses only, no settling up in the app";
  const words = options.map((o) => OPTION_LABEL[o]);
  return `Settles up by ${words.length > 1 ? `${words.slice(0, -1).join(", ")} or ${words.at(-1)}` : words[0]}`;
}

/**
 * Invitations waiting on this person. Joining is one tap. Declining hides
 * the invite at once and is only sent after five seconds, so it can be
 * undone; leaving the page in that window just leaves the invite waiting.
 */
export function InvitesCard({ invites, onChanged, className = "mt-6" }: { invites: Invite[]; onChanged: () => void; className?: string }) {
  const router = useRouter();
  const [joining, setJoining] = useState<string | null>(null);
  const [declined, setDeclined] = useState<{ invite: Invite; timer: ReturnType<typeof setTimeout> } | null>(null);
  const [error, setError] = useState<string | null>(null);

  // A decline still waiting is sent if the card goes away (navigating to a
  // group), read from a ref so undoing never counts as going away.
  const pending = useRef(declined);
  useEffect(() => {
    pending.current = declined;
  }, [declined]);
  useEffect(
    () => () => {
      const d = pending.current;
      if (d) {
        clearTimeout(d.timer);
        void fetch(`/api/invitations/${d.invite.id}/decline`, { method: "POST", keepalive: true });
      }
    },
    []
  );

  async function join(inv: Invite) {
    setJoining(inv.id);
    setError(null);
    try {
      const { groupId } = await api<{ groupId: string }>(`/api/invitations/${inv.id}/accept`, { method: "POST" });
      router.push(`/groups/${groupId}?joined=1`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't join that group.");
      setJoining(null);
      onChanged();
    }
  }

  function decline(inv: Invite) {
    setError(null);
    if (declined) sendDecline(declined.invite, declined.timer);
    const timer = setTimeout(() => sendDecline(inv, null), 5000);
    setDeclined({ invite: inv, timer });
  }

  async function sendDecline(inv: Invite, timer: ReturnType<typeof setTimeout> | null) {
    if (timer) clearTimeout(timer);
    if (pending.current?.invite.id === inv.id) pending.current = null;
    setDeclined((d) => (d?.invite.id === inv.id ? null : d));
    try {
      await api(`/api/invitations/${inv.id}/decline`, { method: "POST" });
    } catch {
      // Already answered or gone; the reload shows where it stands.
    }
    onChanged();
  }

  function undo() {
    if (!declined) return;
    clearTimeout(declined.timer);
    setDeclined(null);
  }

  const shown = invites.filter((i) => i.id !== declined?.invite.id);
  if (shown.length === 0 && !declined && !error) return null;

  return (
    <Card className={className}>
      <CardHeader title={shown.length === 1 ? "1 invite" : `${shown.length} invites`} description="Groups you've been asked to join." />
      {error && (
        <div className="px-5 pb-3">
          <Alert>{error}</Alert>
        </div>
      )}
      <ul className="divide-y divide-[var(--border)]">
        {shown.map((inv) => (
          <li key={inv.id} className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center">
            <div className="flex min-w-0 flex-1 items-center gap-3">
              <Avatar name={inv.groupName} />
              <div className="min-w-0">
                <p className="truncate text-[15px] font-medium">
                  {inv.emoji ? `${inv.emoji} ` : ""}
                  {inv.groupName}
                </p>
                <p className="text-[13px] text-[var(--text-muted)]">
                  {inv.inviter ? `${inv.inviter} invited you` : "You're invited"}
                  {inv.someNames.length > 0 && ` · ${inv.someNames.join(", ")}${inv.memberCount > inv.someNames.length ? ` +${inv.memberCount - inv.someNames.length}` : ""}`}
                </p>
                <p className="text-[12px] text-[var(--text-faint)]">{settleLine(inv.settlementOptions)}</p>
              </div>
            </div>
            <div className="flex gap-2 sm:shrink-0">
              <Button variant="secondary" className="flex-1 sm:flex-none" disabled={joining !== null} onClick={() => decline(inv)} aria-label={`Decline the invite to ${inv.groupName}`}>
                Decline
              </Button>
              <Button className="flex-1 sm:flex-none" loading={joining === inv.id} disabled={joining !== null && joining !== inv.id} onClick={() => join(inv)}>
                Join group
              </Button>
            </div>
          </li>
        ))}
      </ul>
      <div aria-live="polite">
        {declined && (
          <div className="flex items-center justify-between gap-3 border-t border-[var(--border)] px-5 py-3 text-[13px]">
            <span className="min-w-0 truncate text-[var(--text-muted)]">Declined {declined.invite.groupName}.</span>
            <Button size="sm" variant="ghost" onClick={undo}>
              Undo
            </Button>
          </div>
        )}
      </div>
    </Card>
  );
}
