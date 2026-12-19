"use client";

import QRCode from "qrcode";
import { useEffect, useState } from "react";
import { CheckIcon, CopyIcon, ExternalLinkIcon } from "@/components/icons";
import { Alert, Button, Dialog, Field, Select } from "@/components/ui";
import { api } from "@/lib/client";

type Link = { url: string | null; expiresAt: string; maxUses: number; useCount: number };

const fmt = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });

/**
 * The group's shareable link: copy it, share it with the phone's share sheet,
 * or show a QR code for people standing next to you. Anyone who opens it
 * while signed in joins; the creator decides how long it lasts and how many
 * people can use it, and can reset it.
 */
export function InviteLinkButton({ groupId, groupName, isOwner }: { groupId: string; groupName: string; isOwner: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="sm" className="h-11 w-full sm:h-9 sm:w-auto" onClick={() => setOpen(true)}>
        Invite people
      </Button>
      {open && <InviteLinkDialog groupId={groupId} groupName={groupName} isOwner={isOwner} onClose={() => setOpen(false)} />}
    </>
  );
}

export function InviteLinkDialog({ groupId, groupName, isOwner, onClose }: { groupId: string; groupName: string; isOwner: boolean; onClose: () => void }) {
  const [link, setLink] = useState<Link | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [qr, setQr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);

  async function load() {
    setError(null);
    try {
      setLink(await api<Link>(`/api/groups/${groupId}/invite-link`, { method: "POST" }));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't get the link.");
    }
  }

  useEffect(() => {
    let cancelled = false;
    api<Link>(`/api/groups/${groupId}/invite-link`, { method: "POST" })
      .then((l) => !cancelled && setLink(l))
      .catch((e) => !cancelled && setError(e instanceof Error ? e.message : "Couldn't get the link."));
    return () => {
      cancelled = true;
    };
  }, [groupId]);

  async function copy() {
    if (!link?.url) return;
    try {
      await navigator.clipboard.writeText(link.url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setError("Couldn't copy. Press and hold the link to copy it.");
    }
  }

  async function share() {
    if (!link?.url) return;
    try {
      await navigator.share({ title: `Join ${groupName} on Squared`, url: link.url });
    } catch {
      // Dismissed, or not allowed: the link is on screen to copy instead.
    }
  }

  async function showQr() {
    if (!link?.url) return;
    setQr(await QRCode.toDataURL(link.url, { margin: 1, width: 480, errorCorrectionLevel: "M" }));
  }

  async function change(body: Record<string, unknown>) {
    setBusy(true);
    setError(null);
    try {
      setLink(await api<Link>(`/api/groups/${groupId}/invite-link`, { method: "PATCH", body }));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't change that.");
    } finally {
      setBusy(false);
    }
  }

  async function reset() {
    setBusy(true);
    setError(null);
    try {
      await api(`/api/groups/${groupId}/invite-link`, { method: "DELETE" });
      setConfirmReset(false);
      setQr(null);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't reset the link.");
    } finally {
      setBusy(false);
    }
  }

  const canShare = typeof navigator !== "undefined" && typeof navigator.share === "function";

  return (
    <Dialog open onClose={() => !busy && onClose()} title={`Invite people to ${groupName}`} description="Drop this link in your group chat. Anyone who opens it can join.">
      <div className="flex flex-col gap-4 p-5">
        {!link && !error && <p className="text-[13px] text-[var(--text-muted)]">Getting the link…</p>}
        {link?.url && (
          <>
            <div className="flex items-center gap-2">
              <input
                readOnly
                aria-label="Invite link"
                value={link.url}
                onFocus={(e) => e.currentTarget.select()}
                className="h-11 min-w-0 flex-1 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-subtle)] px-3 text-[16px] text-[var(--text)]"
              />
              <Button size="sm" className="h-11 shrink-0" onClick={copy}>
                {copied ? <CheckIcon className="h-4 w-4" /> : <CopyIcon className="h-4 w-4" />}
                {copied ? "Copied" : "Copy"}
              </Button>
            </div>
            <p role="status" className="text-[13px] text-[var(--text-muted)]">
              {copied
                ? `Link copied. Anyone with it can join until ${fmt(link.expiresAt)}.`
                : `Works until ${fmt(link.expiresAt)} · ${link.useCount} of ${link.maxUses} people have used it.`}
            </p>
            <div className="flex flex-wrap gap-2">
              {canShare && (
                <Button variant="secondary" size="sm" className="h-11 flex-1 sm:h-9" onClick={share}>
                  <ExternalLinkIcon className="h-4 w-4" />
                  Share
                </Button>
              )}
              <Button variant="secondary" size="sm" className="h-11 flex-1 sm:h-9" onClick={() => (qr ? setQr(null) : showQr())}>
                {qr ? "Hide QR code" : "Show QR code"}
              </Button>
            </div>
            {qr && (
              // A data URL from the qrcode library: an image, not markup, so
              // nothing from the link can run.
              // eslint-disable-next-line @next/next/no-img-element
              <img src={qr} alt={`QR code that opens the invite link for ${groupName}`} className="mx-auto w-full max-w-[240px] rounded-lg bg-white p-2" />
            )}
          </>
        )}
        {link && !link.url && <Alert tone="warning">This link can&apos;t be shown any more. {isOwner ? "Reset it to get a new one." : "Ask the group's creator to reset it."}</Alert>}
        {isOwner && link && (
          <div className="flex flex-col gap-3 border-t border-[var(--border)] pt-4">
            <p className="text-[13px] font-medium">Link settings</p>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Works for">
                {({ id }) => (
                  <Select id={id} defaultValue="" disabled={busy} onChange={(e) => e.target.value && change({ duration: e.target.value })}>
                    <option value="">Change…</option>
                    <option value="24h">24 hours</option>
                    <option value="7d">7 days</option>
                    <option value="30d">30 days</option>
                  </Select>
                )}
              </Field>
              <Field label="Up to">
                {({ id }) => (
                  <Select id={id} value={String(link.maxUses)} disabled={busy} onChange={(e) => change({ maxUses: Number(e.target.value) })}>
                    {[5, 10, 25, 50].map((n) => (
                      <option key={n} value={n}>
                        {n} people
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
            </div>
            {!confirmReset ? (
              <Button variant="ghost" size="sm" className="h-11 self-start sm:h-9" disabled={busy} onClick={() => setConfirmReset(true)}>
                Reset link
              </Button>
            ) : (
              <div className="flex flex-col gap-2 rounded-lg border border-[var(--border)] p-3">
                <p className="text-[13px] text-[var(--text-muted)]">The current link stops working right away. People who already joined stay in the group.</p>
                <div className="flex gap-2">
                  <Button variant="secondary" size="sm" className="h-11 flex-1 sm:h-9" onClick={() => setConfirmReset(false)} disabled={busy}>
                    Keep it
                  </Button>
                  <Button variant="danger" size="sm" className="h-11 flex-1 sm:h-9" loading={busy} onClick={reset}>
                    Reset link
                  </Button>
                </div>
              </div>
            )}
          </div>
        )}
        {error && <Alert>{error}</Alert>}
      </div>
    </Dialog>
  );
}
