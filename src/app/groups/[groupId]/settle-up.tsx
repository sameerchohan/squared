"use client";

import { useEffect, useState } from "react";
import { CheckIcon, CopyIcon, ExternalLinkIcon } from "@/components/icons";
import { Alert, Avatar, Button, CollapsibleCard, Dialog, Field, Input, Select, Toast, cx } from "@/components/ui";
import type { PaymentApp } from "@/db/schema";
import { achGrossUp } from "@/lib/ach-fee";
import { api, RequestError } from "@/lib/client";
import { formatCents, parseDollarsToCents } from "@/lib/format";
import type { HandoffOption } from "@/lib/payment-links";
import type { SettlementOption } from "@/lib/settlement-modes";
import { APP_LABEL, timeAgo } from "@/lib/settlement-ui";

export type SettleMember = {
  id: string;
  name: string;
  stripeOnboardingStatus: string;
  availableApps: { venmo: boolean; cashapp: boolean; zelle: boolean; venmoRequests: boolean; preferred: string | null };
};
export type SettleSettlement = {
  id: string;
  fromUser: string;
  toUser: string;
  amountCents: number;
  method: string;
  status: string;
  paymentApp: string | null;
  createdAt: string;
};
type Transfer = { fromUser: string; toUser: string; amountCents: number };

/** On a phone the payment app is opened in place; on a desktop, in a new tab. */
function isTouchDevice() {
  return typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)").matches === true;
}

/**
 * Opens a link once a request has finished. A desktop browser only allows a
 * new tab from inside the click itself, so the tab is opened blank during the
 * click and pointed at the link afterwards; a phone just navigates.
 */
function prepareToOpen(): { go: (url: string) => boolean; cancel: () => void } {
  if (isTouchDevice()) {
    return { go: (url) => (window.location.assign(url), true), cancel: () => {} };
  }
  const tab = window.open("", "_blank");
  if (tab) tab.opener = null;
  return {
    go: (url) => {
      if (!tab) return false;
      tab.location.href = url;
      return true;
    },
    cancel: () => tab?.close(),
  };
}

const appName = (app: string | null) => APP_LABEL[app as PaymentApp] ?? "the app";

/* ------------------------------------------------------------------------ */
/* Payee: payments someone says they've sent you.                           */
/* ------------------------------------------------------------------------ */

const DECLINE_REASONS = ["Not in my Venmo yet", "Wrong amount"];

export function PendingConfirmations({
  groupId,
  settlements,
  meId,
  nameOf,
  onChanged,
}: {
  groupId: string;
  settlements: SettleSettlement[];
  meId: string;
  nameOf: (id: string) => string;
  onChanged: () => void;
}) {
  const waiting = settlements.filter((s) => s.status === "awaiting_confirmation" && s.toUser === meId);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [declining, setDeclining] = useState<SettleSettlement | null>(null);

  if (waiting.length === 0) return null;

  async function confirm(s: SettleSettlement) {
    setError(null);
    setBusy(s.id);
    try {
      await api(`/api/groups/${groupId}/settlements/${s.id}/resolve`, { method: "POST", body: { action: "confirm" } });
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't confirm that.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <section
      aria-labelledby="to-confirm-heading"
      className="rounded-xl border border-[var(--warning)]/30 bg-[var(--warning-subtle)] p-4 sm:p-5"
    >
      <h2 id="to-confirm-heading" className="text-[15px] font-semibold text-[var(--text)]">
        {waiting.length === 1 ? "A payment to confirm" : `${waiting.length} payments to confirm`}
      </h2>
      {error && (
        <div className="mt-3">
          <Alert>{error}</Alert>
        </div>
      )}
      <ul className="mt-3 flex flex-col gap-2.5">
        {waiting.map((s) => (
          <li key={s.id} className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-4 py-3">
            <p className="text-[14px] text-[var(--text)]">
              <span className="font-medium">{nameOf(s.fromUser)}</span> says they sent you{" "}
              <span className="tnum font-semibold">{formatCents(s.amountCents)}</span> on {appName(s.paymentApp)}
              <span className="text-[var(--text-muted)]"> · {timeAgo(s.createdAt)}</span>
            </p>
            <p className="mt-1 text-[12px] text-[var(--text-muted)]">
              Only tap Got it once you see the money in {appName(s.paymentApp)}.
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <Button
                size="sm"
                className="h-11 flex-1 sm:h-9 sm:flex-none"
                loading={busy === s.id}
                disabled={busy !== null}
                onClick={() => confirm(s)}
              >
                <CheckIcon className="h-4 w-4" />
                Got it
              </Button>
              <Button
                variant="secondary"
                size="sm"
                className="h-11 flex-1 sm:h-9 sm:flex-none"
                disabled={busy !== null}
                onClick={() => setDeclining(s)}
              >
                Didn&apos;t get it
              </Button>
            </div>
          </li>
        ))}
      </ul>
      <DeclineDialog
        // A new key per payment starts the form empty each time it opens.
        key={declining?.id ?? "none"}
        groupId={groupId}
        settlement={declining}
        payerName={declining ? nameOf(declining.fromUser) : ""}
        onClose={() => setDeclining(null)}
        onDone={() => {
          setDeclining(null);
          onChanged();
        }}
      />
    </section>
  );
}

function DeclineDialog({
  groupId,
  settlement,
  payerName,
  onClose,
  onDone,
}: {
  groupId: string;
  settlement: SettleSettlement | null;
  payerName: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const [choice, setChoice] = useState<string>("");
  const [other, setOther] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reason = choice === "other" ? other.trim() : choice;

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!settlement) return;
    if (Array.from(reason).length > 200) {
      setError("Keep the reason to 200 characters.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await api(`/api/groups/${groupId}/settlements/${settlement.id}/resolve`, {
        method: "POST",
        body: { action: "decline", reason: reason || null },
      });
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't record that.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      open={settlement !== null}
      onClose={() => !saving && onClose()}
      title="Didn't get it?"
      description={
        settlement
          ? `${payerName} will be told, and the ${formatCents(settlement.amountCents)} goes back to what they owe.`
          : undefined
      }
    >
      <form onSubmit={submit} noValidate className="flex flex-col gap-4 p-5">
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-[13px] font-medium">Reason (optional)</legend>
          {[...DECLINE_REASONS, "other"].map((r) => (
            <label key={r} className="flex min-h-11 cursor-pointer items-center gap-2.5 rounded-lg border border-[var(--border)] px-3 text-[14px] has-[:checked]:border-[var(--brand)] has-[:checked]:bg-[var(--brand-subtle)]">
              <input
                type="radio"
                name="decline-reason"
                value={r}
                checked={choice === r}
                onChange={() => setChoice(r)}
                className="h-4 w-4 accent-[var(--brand)]"
              />
              {r === "other" ? "Something else" : r}
            </label>
          ))}
        </fieldset>
        {choice === "other" && (
          <Field label="What happened?" hint={`${Array.from(other).length}/200`}>
            {({ id, describedBy }) => (
              <Input
                id={id}
                aria-describedby={describedBy}
                value={other}
                maxLength={400}
                onChange={(e) => setOther(e.target.value)}
                autoFocus
              />
            )}
          </Field>
        )}
        {error && <Alert>{error}</Alert>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" size="sm" className="h-11 sm:h-9" onClick={onClose} disabled={saving}>
            Back
          </Button>
          <Button type="submit" variant="danger" size="sm" className="h-11 sm:h-9" loading={saving}>
            Didn&apos;t get it
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/* ------------------------------------------------------------------------ */
/* Settle up: what you owe, what you're waiting on, what you're owed.        */
/* ------------------------------------------------------------------------ */

const OPTION_TEXT: Record<SettlementOption, string> = {
  payment_app: "Venmo, Cash App or Zelle",
  trust: "Trust (mark it paid yourself)",
  ach: "Bank transfer",
};

export function SettleUpCard({
  groupId,
  options,
  suggestedTransfers,
  members,
  settlements,
  meId,
  nameOf,
  onChanged,
  net = [],
}: {
  groupId: string;
  options: SettlementOption[];
  /** Everyone's net position, for who can be recorded as having paid you. */
  net?: { userId: string; netCents: number; invited?: boolean }[];
  suggestedTransfers: Transfer[];
  members: SettleMember[];
  settlements: SettleSettlement[];
  meId: string;
  nameOf: (id: string) => string;
  onChanged: () => void;
}) {
  const mine = suggestedTransfers.filter((t) => t.fromUser === meId);
  const owedToMe = suggestedTransfers.filter((t) => t.toUser === meId);
  const others = suggestedTransfers.filter((t) => t.fromUser !== meId && t.toUser !== meId);
  const myWaiting = settlements.filter((s) => s.status === "awaiting_confirmation" && s.fromUser === meId);

  const [paying, setPaying] = useState<{ transfer: Transfer; via: "app" | "trust" | "ach" } | null>(null);
  const [recording, setRecording] = useState(false);
  // A pop-up, not the card's notice: recording the last payment clears the
  // group, and the card (with anything inside it) goes away.
  const [recorded, setRecorded] = useState<string | null>(null);
  const recordedToast = recorded && <Toast title={recorded} onClose={() => setRecorded(null)} />;
  const myCredit = net.find((n) => n.userId === meId)?.netCents ?? 0;
  // Anyone who owes, people who owe you directly first, so "Record a payment
  // made to me" works however the simplified transfers happen to pair people.
  const payers = net
    // Invited people who haven't joined can't pay anyone yet.
    .filter((n) => n.netCents < 0 && n.userId !== meId && !n.invited)
    .map((n) => {
      const direct = owedToMe.find((t) => t.fromUser === n.userId);
      return { id: n.userId, name: nameOf(n.userId), maxCents: Math.min(-n.netCents, myCredit), suggestedCents: direct?.amountCents ?? null };
    })
    .sort((a, b) => Number(b.suggestedCents !== null) - Number(a.suggestedCents !== null) || a.name.localeCompare(b.name));
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (suggestedTransfers.length === 0 && myWaiting.length === 0) return recordedToast || null;
  const memberOf = (id: string) => members.find((m) => m.id === id);
  const usesApps = options.includes("payment_app");

  return (
    <CollapsibleCard
      title="Settle up"
      description={
        suggestedTransfers.length > 0
          ? `${suggestedTransfers.length} transfer${suggestedTransfers.length === 1 ? "" : "s"} clears the whole group.`
          : "Waiting on payments to be confirmed."
      }
      storageKey="settle-up"
      summary={`${suggestedTransfers.length} transfer${suggestedTransfers.length === 1 ? "" : "s"} would clear the group`}
    >
      <div className="flex flex-col gap-4 p-5">
        {error && <Alert>{error}</Alert>}
        {notice && (
          <p role="status" className="rounded-lg bg-[var(--positive-subtle)] px-3 py-2 text-[13px] text-[var(--positive)]">
            {notice}
          </p>
        )}

        {myWaiting.length > 0 && (
          <WaitingList
            groupId={groupId}
            waiting={myWaiting}
            nameOf={nameOf}
            onChanged={onChanged}
            onError={setError}
          />
        )}

        {mine.length > 0 && (
          <ul className="flex flex-col gap-2.5">
            {mine.map((t) => {
              const recipient = memberOf(t.toUser);
              const apps = recipient?.availableApps;
              const hasAnyApp = Boolean(apps && (apps.venmo || apps.cashapp || apps.zelle));
              return (
                <li
                  key={`mine-${t.toUser}`}
                  className="rounded-lg border border-[var(--brand)]/20 bg-[var(--brand-subtle)] px-4 py-3"
                >
                  <p className="text-[14px] font-medium">
                    Pay {nameOf(t.toUser)} <span className="tnum font-semibold">{formatCents(t.amountCents)}</span>
                  </p>
                  {usesApps && !hasAnyApp && (
                    <RemindLine
                      groupId={groupId}
                      toUser={t.toUser}
                      name={nameOf(t.toUser)}
                      onNotice={setNotice}
                      onError={setError}
                    />
                  )}
                  <div className="mt-3 flex flex-wrap gap-2">
                    {usesApps && (
                      <Button
                        size="sm"
                        className="h-11 flex-1 sm:h-9 sm:flex-none"
                        disabled={!hasAnyApp}
                        onClick={() => setPaying({ transfer: t, via: "app" })}
                      >
                        Pay with an app
                      </Button>
                    )}
                    {options.includes("trust") && (
                      <Button
                        variant={usesApps ? "secondary" : "primary"}
                        size="sm"
                        className="h-11 flex-1 sm:h-9 sm:flex-none"
                        onClick={() => setPaying({ transfer: t, via: "trust" })}
                      >
                        I paid
                      </Button>
                    )}
                    {options.includes("ach") && (
                      <Button
                        variant="secondary"
                        size="sm"
                        className="h-11 flex-1 sm:h-9 sm:flex-none"
                        onClick={() => setPaying({ transfer: t, via: "ach" })}
                      >
                        Pay by bank
                      </Button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}

        {owedToMe.length > 0 && (
          <ul className="flex flex-col gap-2">
            {owedToMe.map((t) => (
              <OwedToMeRow
                key={`owed-${t.fromUser}`}
                groupId={groupId}
                transfer={t}
                payerName={nameOf(t.fromUser)}
                canRequest={usesApps && Boolean(memberOf(t.fromUser)?.availableApps.venmoRequests)}
                onNotice={setNotice}
                onError={setError}
              />
            ))}
          </ul>
        )}

        {others.length > 0 && (
          <ul className="flex flex-col gap-2">
            {others.map((t) => (
              <li key={`other-${t.fromUser}-${t.toUser}`} className="flex items-center gap-2 px-1 text-[13px] text-[var(--text-muted)]">
                <Avatar name={nameOf(t.fromUser)} className="h-6 w-6 text-[10px]" />
                <span>
                  {nameOf(t.fromUser)} pays {nameOf(t.toUser)}{" "}
                  <span className="tnum font-medium text-[var(--text)]">{formatCents(t.amountCents)}</span>
                </span>
              </li>
            ))}
          </ul>
        )}

        {myCredit > 0 && payers.length > 0 && (
          <div className="border-t border-[var(--border)] pt-4">
            <Button variant="secondary" size="sm" className="h-11 w-full sm:h-9 sm:w-auto" onClick={() => setRecording(true)}>
              Record a payment made to me
            </Button>
            <p className="mt-1.5 text-[12px] text-[var(--text-faint)]">
              {"Someone paid you another way and didn't mark it? Record it here."}
            </p>
          </div>
        )}

        <p className="border-t border-[var(--border)] pt-3 text-[12px] leading-relaxed text-[var(--text-faint)]">
          This group settles up with {options.map((o) => OPTION_TEXT[o]).join(" or ")}.{" "}
          {usesApps && "Squared doesn't move the money: payments go through the app you pick."}
        </p>
      </div>

      {paying?.via === "app" && (
        <PayAppDialog
          groupId={groupId}
          transfer={paying.transfer}
          recipientName={nameOf(paying.transfer.toUser)}
          onClose={() => setPaying(null)}
          onChanged={onChanged}
        />
      )}
      {paying?.via === "trust" && (
        <TrustDialog
          groupId={groupId}
          transfer={paying.transfer}
          recipientName={nameOf(paying.transfer.toUser)}
          onClose={() => setPaying(null)}
          onDone={() => {
            setPaying(null);
            onChanged();
          }}
        />
      )}
      {recording && (
        <RecordReceivedDialog
          groupId={groupId}
          payers={payers}
          onClose={() => setRecording(false)}
          onDone={(message) => {
            setRecording(false);
            setError(null);
            setRecorded(message);
            onChanged();
          }}
        />
      )}
      {paying?.via === "ach" && (
        <AchDialog
          groupId={groupId}
          transfer={paying.transfer}
          recipient={memberOf(paying.transfer.toUser)}
          recipientName={nameOf(paying.transfer.toUser)}
          onClose={() => setPaying(null)}
        />
      )}
      {recordedToast}
    </CollapsibleCard>
  );
}

function RemindLine({
  groupId,
  toUser,
  name,
  onNotice,
  onError,
}: {
  groupId: string;
  toUser: string;
  name: string;
  onNotice: (message: string | null) => void;
  onError: (message: string | null) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  return (
    <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[12px] text-[var(--text-muted)]">
      {name} hasn&apos;t added a way to get paid yet.
      {!sent && (
        <button
          type="button"
          disabled={busy}
          className="min-h-11 cursor-pointer font-medium text-[var(--brand)] underline underline-offset-2 disabled:opacity-50 sm:min-h-0"
          onClick={async () => {
            onError(null);
            onNotice(null);
            setBusy(true);
            try {
              await api(`/api/groups/${groupId}/members/${toUser}/remind`, { method: "POST" });
              setSent(true);
              onNotice(`We've emailed ${name} to add how they get paid.`);
            } catch (e) {
              onError(e instanceof Error ? e.message : "Couldn't send the reminder.");
            } finally {
              setBusy(false);
            }
          }}
        >
          Remind them
        </button>
      )}
    </p>
  );
}

function WaitingList({
  groupId,
  waiting,
  nameOf,
  onChanged,
  onError,
}: {
  groupId: string;
  waiting: SettleSettlement[];
  nameOf: (id: string) => string;
  onChanged: () => void;
  onError: (message: string | null) => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [canceling, setCanceling] = useState<SettleSettlement | null>(null);

  async function openAgain(s: SettleSettlement) {
    onError(null);
    const opener = prepareToOpen();
    setBusy(s.id);
    try {
      const { handoff } = await api<{ handoff: HandoffOption }>(`/api/groups/${groupId}/settlements/${s.id}/handoff`);
      if (handoff.kind === "link") {
        if (!opener.go(handoff.url)) window.location.assign(handoff.url);
      } else {
        opener.cancel();
        onError(`Send ${handoff.amountText} to ${handoff.contact} in your bank's app, under Zelle.`);
      }
    } catch (e) {
      opener.cancel();
      onError(e instanceof Error ? e.message : "Couldn't open that.");
    } finally {
      setBusy(null);
    }
  }

  async function cancel() {
    if (!canceling) return;
    setBusy(canceling.id);
    try {
      await api(`/api/groups/${groupId}/settlements/${canceling.id}/resolve`, { method: "POST", body: { action: "cancel" } });
      setCanceling(null);
      onChanged();
    } catch (e) {
      onError(e instanceof Error ? e.message : "Couldn't cancel that.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <ul className="flex flex-col gap-2.5">
      {waiting.map((s) => (
        <li key={s.id} className="rounded-lg border border-[var(--warning)]/30 bg-[var(--warning-subtle)] px-4 py-3">
          <p className="text-[14px]">
            Waiting for {nameOf(s.toUser)} to confirm{" "}
            <span className="tnum font-semibold">{formatCents(s.amountCents)}</span> on {appName(s.paymentApp)}
            <span className="text-[var(--text-muted)]"> · {timeAgo(s.createdAt)}</span>
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button
              variant="secondary"
              size="sm"
              className="h-11 flex-1 sm:h-9 sm:flex-none"
              loading={busy === s.id && !canceling}
              disabled={busy !== null}
              onClick={() => openAgain(s)}
            >
              {s.paymentApp === "zelle" ? "Show Zelle details" : `Open ${appName(s.paymentApp)} again`}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="h-11 flex-1 sm:h-9 sm:flex-none"
              disabled={busy !== null}
              onClick={() => setCanceling(s)}
            >
              Cancel this payment
            </Button>
          </div>
        </li>
      ))}
      <Dialog
        open={canceling !== null}
        onClose={() => busy === null && setCanceling(null)}
        title="Cancel this payment?"
        description={
          canceling
            ? `${nameOf(canceling.toUser)} won't be asked to confirm it, and the ${formatCents(canceling.amountCents)} goes back to what you owe. Only cancel if you didn't send it.`
            : undefined
        }
      >
        <div className="flex justify-end gap-2 p-5">
          <Button variant="secondary" size="sm" className="h-11 sm:h-9" onClick={() => setCanceling(null)} disabled={busy !== null}>
            Keep it
          </Button>
          <Button variant="danger" size="sm" className="h-11 sm:h-9" loading={busy !== null} onClick={cancel}>
            Cancel payment
          </Button>
        </div>
      </Dialog>
    </ul>
  );
}

function OwedToMeRow({
  groupId,
  transfer,
  payerName,
  canRequest,
  onNotice,
  onError,
}: {
  groupId: string;
  transfer: Transfer;
  payerName: string;
  canRequest: boolean;
  onNotice: (message: string | null) => void;
  onError: (message: string | null) => void;
}) {
  const [busy, setBusy] = useState(false);

  async function request() {
    onError(null);
    onNotice(null);
    const opener = prepareToOpen();
    setBusy(true);
    try {
      const { url } = await api<{ url: string }>(
        `/api/groups/${groupId}/request-link?fromUser=${transfer.fromUser}&amountCents=${transfer.amountCents}`
      );
      if (!opener.go(url)) window.location.assign(url);
      onNotice("When they pay, confirm it here.");
    } catch (e) {
      opener.cancel();
      onError(e instanceof Error ? e.message : "Couldn't make that request.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <li className="flex flex-wrap items-center gap-3 rounded-lg border border-[var(--border)] px-4 py-3">
      <p className="min-w-0 flex-1 text-[14px]">
        {payerName} owes you <span className="tnum font-semibold">{formatCents(transfer.amountCents)}</span>
      </p>
      {canRequest && (
        <Button variant="secondary" size="sm" className="h-11 w-full sm:h-9 sm:w-auto" loading={busy} onClick={request}>
          Request on Venmo
        </Button>
      )}
    </li>
  );
}

/* ------------------------------------------------------------------------ */
/* The three ways to pay.                                                   */
/* ------------------------------------------------------------------------ */

function AmountField({
  value,
  onChange,
  maxCents,
  error,
}: {
  value: string;
  onChange: (v: string) => void;
  maxCents: number;
  error?: string;
}) {
  return (
    <Field label="Amount" hint={`Up to ${formatCents(maxCents)}. Pay part of it if you like.`} error={error}>
      {({ id, describedBy, invalid }) => (
        <div className="relative">
          <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[16px] text-[var(--text-muted)]">
            $
          </span>
          <Input
            id={id}
            aria-describedby={describedBy}
            inputMode="decimal"
            className="pl-7 tnum"
            invalid={invalid}
            value={value}
            onChange={(e) => onChange(e.target.value)}
          />
        </div>
      )}
    </Field>
  );
}

function useAmount(maxCents: number) {
  const [text, setText] = useState((maxCents / 100).toFixed(2));
  const cents = parseDollarsToCents(text);
  const error =
    cents === null || cents < 1
      ? "Enter an amount like 12.50."
      : cents > maxCents
        ? `That's more than you owe (${formatCents(maxCents)}).`
        : undefined;
  return { text, setText, cents: error ? null : cents, error };
}

function CopyRow({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-center justify-between gap-3 rounded-lg border border-[var(--border)] px-3 py-2">
      <div className="min-w-0">
        <p className="text-[12px] text-[var(--text-muted)]">{label}</p>
        <p className="truncate text-[15px] font-medium tnum">{value}</p>
      </div>
      <Button
        type="button"
        variant="secondary"
        size="sm"
        className="h-11 shrink-0 sm:h-9"
        aria-label={`Copy ${label.toLowerCase()}`}
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(value);
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
          } catch {
            // Clipboard refused (an old browser, or no permission): the value
            // is on screen to copy by hand.
          }
        }}
      >
        {copied ? <CheckIcon className="h-4 w-4" /> : <CopyIcon className="h-4 w-4" />}
        {copied ? "Copied" : "Copy"}
      </Button>
    </div>
  );
}

function PayAppDialog({
  groupId,
  transfer,
  recipientName,
  onClose,
  onChanged,
}: {
  groupId: string;
  transfer: Transfer;
  recipientName: string;
  onClose: () => void;
  onChanged: () => void;
}) {
  const amount = useAmount(transfer.amountCents);
  const [options, setOptions] = useState<HandoffOption[] | null>(null);
  const [step, setStep] = useState<{ kind: "choose" } | { kind: "zelle"; contact: string } | { kind: "sent"; app: PaymentApp; url: string | null; bestEffort: boolean }>({
    kind: "choose",
  });
  const [busy, setBusy] = useState<PaymentApp | null>(null);
  const [error, setError] = useState<string | null>(null);
  const touch = isTouchDevice();

  useEffect(() => {
    let cancelled = false;
    api<{ options: HandoffOption[] }>(
      `/api/groups/${groupId}/pay-options?toUser=${transfer.toUser}&amountCents=${transfer.amountCents}`
    )
      .then(({ options }) => !cancelled && setOptions(options))
      .catch((e) => !cancelled && setError(e instanceof Error ? e.message : "Couldn't load how to pay them."));
    return () => {
      cancelled = true;
    };
  }, [groupId, transfer.toUser, transfer.amountCents]);

  // An app-scheme link does nothing in a desktop browser, so it isn't offered there.
  const usable = (options ?? []).filter((o) => !(o.app === "venmo" && o.mobileOnly && !touch));

  async function create(app: PaymentApp) {
    return api<{ settlementId: string; handoff: HandoffOption | null }>(`/api/groups/${groupId}/settlements`, {
      method: "POST",
      body: { toUser: transfer.toUser, amountCents: amount.cents, method: "payment_app", paymentApp: app },
    });
  }

  async function payWithLink(option: Extract<HandoffOption, { kind: "link" }>) {
    if (amount.cents === null) return;
    setError(null);
    const opener = prepareToOpen();
    setBusy(option.app);
    try {
      const { handoff } = await create(option.app);
      const url = handoff?.kind === "link" ? handoff.url : option.url;
      const bestEffort = option.app === "venmo" && option.bestEffort;
      setStep({ kind: "sent", app: option.app, url, bestEffort });
      onChanged();
      if (!opener.go(url)) window.location.assign(url);
    } catch (e) {
      opener.cancel();
      setError(
        e instanceof RequestError && e.details.settlementId
          ? `${e.message} It's listed under Settle up.`
          : e instanceof Error
            ? e.message
            : "Couldn't start that payment."
      );
    } finally {
      setBusy(null);
    }
  }

  async function zelleSent() {
    if (amount.cents === null) return;
    setError(null);
    setBusy("zelle");
    try {
      await create("zelle");
      setStep({ kind: "sent", app: "zelle", url: null, bestEffort: false });
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't record that.");
    } finally {
      setBusy(null);
    }
  }

  const sentAmount = amount.cents !== null ? formatCents(amount.cents) : "";

  return (
    <Dialog
      open
      onClose={() => busy === null && onClose()}
      title={
        step.kind !== "sent"
          ? `Pay ${recipientName}`
          : step.app === "zelle"
            ? "Payment sent"
            : `Finish in ${APP_LABEL[step.app]}`
      }
      description={step.kind === "choose" ? "Squared doesn't move the money. Your payment goes through the app you pick." : undefined}
    >
      <div className="flex flex-col gap-4 p-5">
        {step.kind === "choose" && (
          <>
            <AmountField value={amount.text} onChange={amount.setText} maxCents={transfer.amountCents} error={amount.error} />
            {options === null && !error && <p className="text-[13px] text-[var(--text-muted)]">Loading how to pay {recipientName}…</p>}
            {options !== null && usable.length === 0 && (
              <Alert tone="warning">
                {recipientName} hasn&apos;t added a way to get paid
                {options.length > 0 ? " that works on this device. Try from your phone." : " yet."}
              </Alert>
            )}
            <div className="flex flex-col gap-2">
              {usable.map((o) =>
                o.kind === "link" ? (
                  <div key={o.app}>
                    <Button
                      className="w-full"
                      loading={busy === o.app}
                      disabled={busy !== null || amount.cents === null}
                      onClick={() => payWithLink(o)}
                    >
                      Pay with {APP_LABEL[o.app]}
                      <ExternalLinkIcon className="h-4 w-4" />
                    </Button>
                    {o.app === "venmo" && o.bestEffort && (
                      <p className="mt-1 text-[12px] text-[var(--text-muted)]">
                        If Venmo doesn&apos;t find {recipientName}, search for them by name.
                      </p>
                    )}
                    {o.app === "cashapp" && (
                      <p className="mt-1 text-[12px] text-[var(--text-muted)]">Cash App can&apos;t carry a note, so add one there if you like.</p>
                    )}
                  </div>
                ) : (
                  <Button
                    key={o.app}
                    variant="secondary"
                    className="w-full"
                    disabled={busy !== null || amount.cents === null}
                    onClick={() => setStep({ kind: "zelle", contact: o.contact })}
                  >
                    Pay with Zelle
                  </Button>
                )
              )}
            </div>
          </>
        )}

        {step.kind === "zelle" && amount.cents !== null && (
          <>
            <p className="text-[14px] leading-relaxed text-[var(--text-muted)]">
              Open your bank&apos;s app, go to Zelle, and send {sentAmount} to {step.contact}. Then tap I sent it.
            </p>
            <CopyRow label="Zelle contact" value={step.contact} />
            <CopyRow label="Amount" value={(amount.cents / 100).toFixed(2)} />
            <div className="flex justify-end gap-2">
              <Button variant="secondary" size="sm" className="h-11 sm:h-9" onClick={() => setStep({ kind: "choose" })} disabled={busy !== null}>
                Back
              </Button>
              <Button size="sm" className="h-11 sm:h-9" loading={busy === "zelle"} onClick={zelleSent}>
                I sent it
              </Button>
            </div>
          </>
        )}

        {step.kind === "sent" && (
          <>
            <p className="text-[14px] leading-relaxed text-[var(--text-muted)]">
              {step.app === "zelle"
                ? `We've told ${recipientName} to expect ${sentAmount} on Zelle.`
                : `Finish in ${APP_LABEL[step.app]}, then come back. We've told ${recipientName} to expect ${sentAmount}.`}{" "}
              It counts as paid once they confirm it arrived.
            </p>
            {step.bestEffort && (
              <p className="text-[13px] text-[var(--text-muted)]">If Venmo doesn&apos;t find {recipientName}, search for them by name.</p>
            )}
            <div className="flex flex-wrap justify-end gap-2">
              {step.url && (
                <a
                  href={step.url}
                  target={touch ? undefined : "_blank"}
                  rel="noopener noreferrer"
                  className="inline-flex h-11 items-center gap-2 rounded-lg border border-[var(--border-strong)] px-4 text-sm font-medium hover:bg-[var(--surface-subtle)] sm:h-9"
                >
                  Open {APP_LABEL[step.app]} again
                  <ExternalLinkIcon className="h-4 w-4" />
                </a>
              )}
              <Button size="sm" className="h-11 sm:h-9" onClick={onClose}>
                Done
              </Button>
            </div>
          </>
        )}

        {error && <Alert>{error}</Alert>}
      </div>
    </Dialog>
  );
}

function TrustDialog({
  groupId,
  transfer,
  recipientName,
  onClose,
  onDone,
}: {
  groupId: string;
  transfer: Transfer;
  recipientName: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const amount = useAmount(transfer.amountCents);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function record() {
    if (amount.cents === null) return;
    setSaving(true);
    setError(null);
    try {
      await api(`/api/groups/${groupId}/settlements`, {
        method: "POST",
        body: { toUser: transfer.toUser, amountCents: amount.cents, method: "cash" },
      });
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't record that payment.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open onClose={() => !saving && onClose()} title="Mark this as paid?">
      <div className="flex flex-col gap-4 p-5">
        <AmountField value={amount.text} onChange={amount.setText} maxCents={transfer.amountCents} error={amount.error} />
        <p className="text-[14px] leading-relaxed text-[var(--text-muted)]">
          This records that you already sent {recipientName}{" "}
          {amount.cents !== null ? formatCents(amount.cents) : "this"} outside Squared. Their balance clears too, and
          everyone in the group sees the payment.
        </p>
        {error && <Alert>{error}</Alert>}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" size="sm" className="h-11 sm:h-9" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button size="sm" className="h-11 sm:h-9" loading={saving} disabled={amount.cents === null} onClick={record}>
            Yes, I paid them
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

function AchDialog({
  groupId,
  transfer,
  recipient,
  recipientName,
  onClose,
}: {
  groupId: string;
  transfer: Transfer;
  recipient: SettleMember | undefined;
  recipientName: string;
  onClose: () => void;
}) {
  const amount = useAmount(transfer.amountCents);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ready = recipient?.stripeOnboardingStatus === "active";
  const fee = amount.cents !== null ? achGrossUp(amount.cents) : null;

  async function start() {
    if (amount.cents === null) return;
    setBusy(true);
    setError(null);
    try {
      const { checkoutUrl } = await api<{ checkoutUrl: string }>(`/api/groups/${groupId}/settlements`, {
        method: "POST",
        body: { toUser: transfer.toUser, amountCents: amount.cents, method: "stripe" },
      });
      window.location.assign(checkoutUrl);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't start the bank transfer.");
      setBusy(false);
    }
  }

  return (
    <Dialog open onClose={() => !busy && onClose()} title={`Pay ${recipientName} by bank`} description="Test mode: no real money moves.">
      <div className="flex flex-col gap-4 p-5">
        {!ready ? (
          <Alert tone="warning">
            {recipientName} hasn&apos;t finished setting up bank transfers yet, so they can&apos;t receive one.
          </Alert>
        ) : (
          <>
            <AmountField value={amount.text} onChange={amount.setText} maxCents={transfer.amountCents} error={amount.error} />
            {fee && amount.cents !== null && (
              <p className="rounded-lg bg-[var(--surface-subtle)] px-3 py-2.5 text-[14px] tnum" data-testid="ach-fee-line">
                {formatCents(amount.cents)} + {formatCents(fee.feeCents)} bank fee ={" "}
                <span className="font-semibold">{formatCents(fee.totalCents)}</span>
              </p>
            )}
            <p className="text-[13px] text-[var(--text-muted)]">
              {recipientName} receives exactly {amount.cents !== null ? formatCents(amount.cents) : "the amount"}; the fee covers
              the bank transfer. Clears in 3–5 business days.
            </p>
          </>
        )}
        {error && <Alert>{error}</Alert>}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" size="sm" className="h-11 sm:h-9" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button size="sm" className={cx("h-11 sm:h-9")} loading={busy} disabled={!ready || amount.cents === null} onClick={start}>
            Continue to your bank
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

/**
 * "Record a payment made to me": the person who was paid says who paid them
 * and how much, when the payer paid another way and never marked it. It
 * counts at once; the amount starts at what they'd settle in the suggested
 * transfers, and can't be more than they owe you.
 */
function RecordReceivedDialog({
  groupId,
  payers,
  onClose,
  onDone,
}: {
  groupId: string;
  payers: { id: string; name: string; maxCents: number; suggestedCents: number | null }[];
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const [payerId, setPayerId] = useState(payers[0]?.id ?? "");
  const payer = payers.find((p) => p.id === payerId) ?? payers[0];
  const startAt = (p: (typeof payers)[number]) => ((p.suggestedCents ?? p.maxCents) / 100).toFixed(2);
  const [text, setText] = useState(payer ? startAt(payer) : "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const parsed = parseDollarsToCents(text);
  const fieldError =
    parsed === null || parsed < 1
      ? "Enter an amount like 12.50."
      : payer && parsed > payer.maxCents
        ? `That's more than ${payer.name} owes you here (${formatCents(payer.maxCents)}).`
        : undefined;
  const cents = fieldError ? null : parsed;

  async function record() {
    if (cents === null || !payer) return;
    setSaving(true);
    setError(null);
    try {
      await api(`/api/groups/${groupId}/settlements/received`, { method: "POST", body: { fromUser: payer.id, amountCents: cents } });
      onDone(`Recorded ${formatCents(cents)} from ${payer.name}.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't record that payment.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open onClose={() => !saving && onClose()} title="Record a payment made to you" description="For money that reached you outside Squared.">
      <div className="flex flex-col gap-4 p-5">
        <Field label="Who paid you?">
          {({ id }) => (
            <Select
              id={id}
              value={payerId}
              onChange={(e) => {
                setPayerId(e.target.value);
                const next = payers.find((p) => p.id === e.target.value);
                if (next) setText(startAt(next));
              }}
            >
              {payers.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
        {payer && (
          <Field label="Amount" hint={`Up to ${formatCents(payer.maxCents)}, what ${payer.name} owes you here.`} error={fieldError}>
            {({ id, describedBy, invalid }) => (
              <div className="relative">
                <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[16px] text-[var(--text-muted)]">$</span>
                <Input id={id} aria-describedby={describedBy} inputMode="decimal" className="pl-7 tnum" invalid={invalid} value={text} onChange={(e) => setText(e.target.value)} />
              </div>
            )}
          </Field>
        )}
        <p className="text-[14px] leading-relaxed text-[var(--text-muted)]">
          This records that {payer?.name ?? "they"} paid you {cents !== null ? formatCents(cents) : "this"} outside Squared. It counts as paid
          right away, and everyone in the group sees it.
        </p>
        {error && <Alert>{error}</Alert>}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" size="sm" className="h-11 sm:h-9" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button size="sm" className="h-11 sm:h-9" loading={saving} disabled={cents === null} onClick={record}>
            Record payment
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
