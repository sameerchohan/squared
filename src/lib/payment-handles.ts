import { z } from "zod";
import type { PaymentApp } from "@/db/schema";

// The one schema for the ways someone gets paid. It accepts what people
// actually type ("@Sameer-Chohan", "$sameer", "(281) 555-0123") and stores
// the plain form the database checks and the payment links expect. Shared by
// the API and the form, so the two can't disagree about what's valid.

const VENMO = /^[A-Za-z0-9_-]{5,30}$/;
const CASHTAG = /^[A-Za-z][A-Za-z0-9_]{0,19}$/;
const E164 = /^[+][1-9][0-9]{7,14}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * A phone number as E.164 ("+12815550123"), or null if it can't be one.
 * Ten digits, or eleven starting with 1, are read as US numbers; anything
 * else needs its country code written with a leading +.
 */
export function normalizePhone(input: string): string | null {
  const trimmed = input.trim();
  // Digits and the punctuation people put between them, nothing else: a
  // letter O typed for a zero should be refused, not silently dropped.
  if (!/^[+]?[\d\s().-]+$/.test(trimmed)) return null;
  const digits = trimmed.replace(/\D/g, "");
  if (trimmed.startsWith("+")) {
    const candidate = `+${digits}`;
    return E164.test(candidate) ? candidate : null;
  }
  // A US area code never starts with 0 or 1.
  if (digits.length === 10 && /^[2-9]/.test(digits)) return `+1${digits}`;
  if (digits.length === 11 && /^1[2-9]/.test(digits)) return `+${digits}`;
  return null;
}

/** Trimmed, with one leading "@" or "$" removed; empty means none. */
function clean(prefix?: "@" | "$") {
  return (value: string | null) => {
    if (value === null) return null;
    let v = value.trim();
    if (prefix && v.startsWith(prefix)) v = v.slice(1);
    return v === "" ? null : v;
  };
}

const text = z.union([z.string().max(320), z.null()]);

export const paymentHandlesSchema = z
  .strictObject({
    venmoUsername: text
      .transform(clean("@"))
      .refine((v) => v === null || VENMO.test(v), {
        message: "Venmo usernames are 5–30 letters, numbers, hyphens or underscores.",
      }),
    cashappCashtag: text
      .transform(clean("$"))
      .refine((v) => v === null || CASHTAG.test(v), {
        message: "A $cashtag starts with a letter, then up to 19 letters, numbers or underscores.",
      }),
    phoneE164: text
      .transform(clean())
      // An unreadable number is kept as typed so the check below rejects it
      // with a message, rather than being quietly stored as nothing.
      .transform((v) => (v === null ? null : (normalizePhone(v) ?? v)))
      .refine((v) => v === null || E164.test(v), {
        message: "Enter a 10-digit US number, or include the country code with +.",
      }),
    zelleContact: text
      .transform(clean())
      .transform((v) => {
        if (v === null) return null;
        if (v.includes("@")) return v.toLowerCase();
        return normalizePhone(v) ?? v;
      })
      .refine((v) => v === null || (EMAIL.test(v) && v.length <= 254) || E164.test(v), {
        message: "Enter the email or US phone number you use with Zelle.",
      }),
    preferredPaymentApp: z.enum(["venmo", "cashapp", "zelle"]).nullable(),
  })
  .partial();

export type PaymentHandlesInput = z.infer<typeof paymentHandlesSchema>;

export type StoredHandles = {
  venmoUsername: string | null;
  cashappCashtag: string | null;
  phoneE164: string | null;
  zelleContact: string | null;
};

/**
 * Whether someone can be paid through an app at all. Agrees with what
 * buildHandoffOptions can build: Venmo by username, or by a US phone number
 * on its best-effort fallback; Cash App only by cashtag; Zelle by its own
 * contact or any phone number.
 */
export function hasHandleFor(handles: StoredHandles, app: PaymentApp): boolean {
  switch (app) {
    case "venmo":
      return Boolean(handles.venmoUsername) || /^[+]1\d{10}$/.test(handles.phoneE164 ?? "");
    case "cashapp":
      return Boolean(handles.cashappCashtag);
    case "zelle":
      return Boolean(handles.zelleContact) || Boolean(handles.phoneE164);
  }
}

export const APP_NAMES: Record<PaymentApp, string> = {
  venmo: "Venmo",
  cashapp: "Cash App",
  zelle: "Zelle",
};
