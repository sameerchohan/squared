"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { AppShell } from "@/components/app-shell";
import { CheckIcon, ExternalLinkIcon } from "@/components/icons";
import { NavArrow } from "@/components/nav-arrow";
import { Alert, Button, Card, CardHeader, Field, Input, Select } from "@/components/ui";
import { api } from "@/lib/client";
import { hasHandleFor, paymentHandlesSchema } from "@/lib/payment-handles";
import type { Features } from "@/server/group-data";

type Handles = {
  venmoUsername: string | null;
  cashappCashtag: string | null;
  phoneE164: string | null;
  zelleContact: string | null;
  preferredPaymentApp: string | null;
};
type FieldName = "venmoUsername" | "cashappCashtag" | "phoneE164" | "zelleContact";

const FIELDS: { name: FieldName; label: string; placeholder: string; hint: string; inputMode?: "tel" | "email" | "text" }[] = [
  { name: "venmoUsername", label: "Venmo username", placeholder: "@your-username", hint: "As it appears in Venmo, with or without the @." },
  { name: "cashappCashtag", label: "Cash App $cashtag", placeholder: "$yourtag", hint: "With or without the $." },
  {
    name: "phoneE164",
    label: "Phone",
    placeholder: "(281) 555-0123",
    hint: "Optional. Lets people find you on Venmo if you haven't added a username, and works for Zelle.",
    inputMode: "tel",
  },
  {
    name: "zelleContact",
    label: "Zelle email or phone",
    placeholder: "you@example.com",
    hint: "Whatever you registered with Zelle, which may not be the email you use here.",
    inputMode: "email",
  },
];

/** What the server will store for this one field, or the message for why not. */
function validate(name: FieldName, raw: string): { value: string | null } | { error: string } {
  const result = paymentHandlesSchema.safeParse({ [name]: raw });
  if (!result.success) return { error: result.error.issues[0].message };
  return { value: (result.data as Record<string, string | null>)[name] ?? null };
}

export function AccountView({
  me,
  features,
  initialHandles,
  initialInvitePrivacy = "anyone",
  returnTo,
}: {
  me: { name: string; email: string; waiting?: number };
  features: Features;
  initialHandles: Handles;
  initialInvitePrivacy?: InvitePrivacy;
  returnTo: string | null;
}) {
  const [values, setValues] = useState<Record<FieldName, string>>({
    venmoUsername: initialHandles.venmoUsername ?? "",
    cashappCashtag: initialHandles.cashappCashtag ?? "",
    phoneE164: initialHandles.phoneE164 ?? "",
    zelleContact: initialHandles.zelleContact ?? "",
  });
  const [preferred, setPreferred] = useState(initialHandles.preferredPaymentApp ?? "");
  const [errors, setErrors] = useState<Partial<Record<FieldName, string>>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  // The cleaned value of each field as typed, for the Test links and for
  // which apps can be preferred.
  const cleaned = useMemo(() => {
    const out = {} as Record<FieldName, string | null>;
    for (const f of FIELDS) {
      const v = validate(f.name, values[f.name]);
      out[f.name] = "value" in v ? v.value : null;
    }
    return out;
  }, [values]);

  const choosable = (["venmo", "cashapp", "zelle"] as const).filter((app) => hasHandleFor(cleaned, app));

  function checkField(name: FieldName) {
    const v = validate(name, values[name]);
    setErrors((e) => ({ ...e, [name]: "error" in v ? v.error : undefined }));
    return !("error" in v);
  }

  async function save(event: React.FormEvent) {
    event.preventDefault();
    setFormError(null);
    setSaved(false);
    const allValid = FIELDS.map((f) => checkField(f.name)).every(Boolean);
    if (!allValid) return;
    setSaving(true);
    try {
      const body = {
        ...cleaned,
        // A preference for an app you've just removed is dropped rather than
        // refused; the server applies the same rule.
        preferredPaymentApp: preferred && choosable.includes(preferred as (typeof choosable)[number]) ? preferred : null,
      };
      const { handles } = await api<{ handles: Handles }>("/api/me/payment-handles", { method: "PATCH", body });
      setValues({
        venmoUsername: handles.venmoUsername ?? "",
        cashappCashtag: handles.cashappCashtag ?? "",
        phoneE164: handles.phoneE164 ?? "",
        zelleContact: handles.zelleContact ?? "",
      });
      setPreferred(handles.preferredPaymentApp ?? "");
      setSaved(true);
    } catch (e) {
      setFormError(e instanceof Error ? e.message : "Couldn't save that.");
    } finally {
      setSaving(false);
    }
  }

  const testLink = (name: FieldName) => {
    const v = cleaned[name];
    if (!v || errors[name]) return null;
    if (name === "venmoUsername") return { href: `https://venmo.com/${encodeURIComponent(v)}`, label: "Test" };
    if (name === "cashappCashtag") return { href: `https://cash.app/$${encodeURIComponent(v)}`, label: "Test" };
    return null;
  };

  return (
    <AppShell
      user={me}
      features={features}
      hero={
        <div className="animate-in">
          <Link
            href={returnTo ?? "/"}
            className="eyebrow inline-flex items-center gap-1.5 rounded-md text-[var(--on-masthead-muted)] transition-colors duration-150 hover:text-[var(--on-masthead)]"
          >
            <NavArrow className="h-3.5 w-3.5" back />
            {returnTo ? "Back to the group" : "All groups"}
          </Link>
          <h1 className="mt-3 text-[28px] font-semibold leading-tight tracking-tight sm:text-[32px]">Your account</h1>
          <p className="mt-1.5 text-[14px] text-[var(--on-masthead-muted)]">{me.email}</p>
        </div>
      }
    >
      <div className="animate-in mx-auto max-w-xl">
        <Card>
          <CardHeader
            title="Get paid"
            description="Only people in your groups see these, and only when they're paying you."
          />
          <form onSubmit={save} noValidate className="flex flex-col gap-4 p-5">
            {formError && <Alert>{formError}</Alert>}
            {FIELDS.map((f) => {
              const link = testLink(f.name);
              return (
                <Field key={f.name} label={f.label} hint={f.hint} error={errors[f.name]}>
                  {({ id, describedBy, invalid }) => (
                    <div className="flex items-center gap-2">
                      <Input
                        id={id}
                        name={f.name}
                        aria-describedby={describedBy}
                        placeholder={f.placeholder}
                        autoComplete="off"
                        autoCapitalize="none"
                        spellCheck={false}
                        inputMode={f.inputMode}
                        invalid={invalid}
                        value={values[f.name]}
                        onChange={(e) => {
                          setValues((v) => ({ ...v, [f.name]: e.target.value }));
                          setSaved(false);
                          if (errors[f.name]) setErrors((x) => ({ ...x, [f.name]: undefined }));
                        }}
                        onBlur={() => checkField(f.name)}
                      />
                      {link && (
                        <a
                          href={link.href}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex h-11 shrink-0 items-center gap-1.5 rounded-lg px-3 text-[13px] font-medium text-[var(--brand)] hover:bg-[var(--surface-subtle)]"
                          aria-label={`Test your ${f.label} (opens your profile)`}
                        >
                          {link.label}
                          <ExternalLinkIcon className="h-3.5 w-3.5" />
                        </a>
                      )}
                    </div>
                  )}
                </Field>
              );
            })}

            <Field
              label="Preferred app"
              hint={choosable.length === 0 ? "Add one of the above first." : "Shown first to people paying you."}
            >
              {({ id, describedBy }) => (
                <Select
                  id={id}
                  aria-describedby={describedBy}
                  value={choosable.includes(preferred as (typeof choosable)[number]) ? preferred : ""}
                  disabled={choosable.length === 0}
                  onChange={(e) => {
                    setPreferred(e.target.value);
                    setSaved(false);
                  }}
                >
                  <option value="">No preference</option>
                  {choosable.includes("venmo") && <option value="venmo">Venmo</option>}
                  {choosable.includes("cashapp") && <option value="cashapp">Cash App</option>}
                  {choosable.includes("zelle") && <option value="zelle">Zelle</option>}
                </Select>
              )}
            </Field>

            {saved && (
              <div
                role="status"
                className="flex flex-wrap items-center gap-2 rounded-lg border border-[var(--positive)]/25 bg-[var(--positive-subtle)] px-3 py-2 text-[13px] text-[var(--positive)]"
              >
                <CheckIcon className="h-4 w-4" />
                Saved.
                {returnTo && (
                  <Link href={returnTo} className="font-medium underline underline-offset-2">
                    Back to the group
                  </Link>
                )}
              </div>
            )}
            <Button type="submit" loading={saving} className="w-full sm:w-auto sm:self-end">
              Save
            </Button>
          </form>
        </Card>
        <InvitePrivacyCard initial={initialInvitePrivacy} />
      </div>
    </AppShell>
  );
}

type InvitePrivacy = "anyone" | "friends_only";

const PRIVACY_CHOICES: { value: InvitePrivacy; label: string; hint: string }[] = [
  { value: "anyone", label: "Anyone with my email", hint: "Invites from people you don't know yet still show up for you to accept or decline." },
  { value: "friends_only", label: "Only friends", hint: "Anyone else's invite never reaches you, and they aren't told." },
];

/** Who can invite this person to groups. Saved the moment it's picked. */
function InvitePrivacyCard({ initial }: { initial: InvitePrivacy }) {
  const [value, setValue] = useState<InvitePrivacy>(initial);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function choose(next: InvitePrivacy) {
    if (next === value) return;
    const before = value;
    setValue(next);
    setSaving(true);
    setError(null);
    setStatus(null);
    try {
      await api("/api/me/privacy", { method: "PATCH", body: { invitePrivacy: next } });
      setStatus(next === "friends_only" ? "Saved. Only friends can invite you now." : "Saved. Anyone with your email can invite you.");
    } catch (e) {
      setValue(before);
      setError(e instanceof Error ? e.message : "Couldn't save that. Try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card className="mt-6">
      <CardHeader title="Who can invite you to groups" description="Friends can always invite you. Nobody is told which you picked." />
      <fieldset className="flex flex-col gap-2 p-5" disabled={saving}>
        <legend className="sr-only">Who can invite you to groups</legend>
        {error && <Alert>{error}</Alert>}
        {PRIVACY_CHOICES.map((c) => (
          <label
            key={c.value}
            className="flex min-h-11 cursor-pointer items-start gap-3 rounded-lg border border-[var(--border)] px-3 py-2.5 has-[:checked]:border-[var(--brand)] has-[:checked]:bg-[var(--brand-subtle)]"
          >
            <input
              type="radio"
              name="invite-privacy"
              value={c.value}
              checked={value === c.value}
              onChange={() => choose(c.value)}
              className="mt-1 h-4 w-4 accent-[var(--brand)]"
            />
            <span>
              <span className="block text-[14px] font-medium">{c.label}</span>
              <span className="block text-[12px] text-[var(--text-muted)]">{c.hint}</span>
            </span>
          </label>
        ))}
        <p role="status" className="min-h-5 text-[13px] text-[var(--positive)]">
          {status}
        </p>
      </fieldset>
    </Card>
  );
}
