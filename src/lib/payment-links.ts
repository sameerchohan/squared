import type { PaymentApp } from "@/db/schema";
import { centsToDecimal, MAX_AMOUNT_CENTS } from "./format";

// Handing a payment off to Venmo, Cash App or Zelle. Squared never moves the
// money; it opens the app with as much filled in as that app allows, and the
// payee confirms in Squared once it has arrived. Pure: no I/O, so every link
// can be checked in a test.

export type RecipientHandles = {
  venmoUsername: string | null;
  cashappCashtag: string | null;
  phoneE164: string | null;
  zelleContact: string | null;
  preferredPaymentApp: PaymentApp | string | null;
};

export type HandoffOption =
  | {
      app: "venmo";
      kind: "link";
      url: string;
      /** The link relies on behaviour Venmo doesn't document. */
      bestEffort: boolean;
      /** An app-scheme link that does nothing on a desktop browser. */
      mobileOnly: boolean;
    }
  | { app: "cashapp"; kind: "link"; url: string; noteSupported: false }
  | { app: "zelle"; kind: "copy"; contact: string; amountText: string };

const NOTE_LIMIT = 140;
const DEFAULT_ORDER: PaymentApp[] = ["venmo", "cashapp", "zelle"];

/**
 * "Squared · Austin Trip", so the payee can tell what a payment was for when
 * they look at it in their app. At most 140 characters, counted as the user
 * would count them: an emoji is one, and is never cut in half. Control
 * characters (a pasted newline, say) become spaces, which Venmo accepts.
 */
export function buildPaymentNote(groupName: string): string {
  const cleaned = groupName
    .replace(/[\u0000-\u001F\u007F-\u009F]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const note = cleaned ? `Squared · ${cleaned}` : "Squared";
  return Array.from(note).slice(0, NOTE_LIMIT).join("");
}

/** The amount as a link wants it, after checking it's a real one. */
function amountFor(amountCents: number): string {
  if (!Number.isSafeInteger(amountCents) || amountCents < 1 || amountCents > MAX_AMOUNT_CENTS) {
    throw new RangeError(`Not a payable amount: ${amountCents} cents`);
  }
  return centsToDecimal(amountCents);
}

/** A handle as stored, or null if there isn't a usable one. */
function handle(value: string | null, prefix?: "@" | "$"): string | null {
  let cleaned = (value ?? "").trim();
  if (prefix && cleaned.startsWith(prefix)) cleaned = cleaned.slice(1);
  return cleaned || null;
}

function venmoUserLink(username: string, txn: "pay" | "charge", amount: string, note: string) {
  // venmo.com/{username} is a universal link: the app opens it on a phone
  // that has Venmo, and venmo.com handles it anywhere else.
  return `https://venmo.com/${encodeURIComponent(username)}?txn=${txn}&amount=${amount}&note=${encodeURIComponent(note)}`;
}

/** A US number's ten digits, which is the only form Venmo's recipients takes. */
function usTenDigits(phoneE164: string | null): string | null {
  const match = /^\+1(\d{10})$/.exec(phoneE164?.trim() ?? "");
  return match ? match[1] : null;
}

function venmoOption(r: RecipientHandles, amount: string, note: string): HandoffOption | null {
  const username = handle(r.venmoUsername, "@");
  if (username) {
    return {
      app: "venmo",
      kind: "link",
      url: venmoUserLink(username, "pay", amount, note),
      bestEffort: false,
      mobileOnly: false,
    };
  }
  // Without a username, the app scheme can still be pointed at a phone
  // number. Venmo doesn't document phone numbers as recipients, so it may
  // not find the person; the UI says so and only offers it on phones, since
  // venmo:// does nothing in a desktop browser.
  const digits = usTenDigits(r.phoneE164);
  if (digits) {
    return {
      app: "venmo",
      kind: "link",
      url: `venmo://paycharge?txn=pay&recipients=${digits}&amount=${amount}&note=${encodeURIComponent(note)}`,
      bestEffort: true,
      mobileOnly: true,
    };
  }
  return null;
}

function cashAppOption(r: RecipientHandles, amount: string): HandoffOption | null {
  const cashtag = handle(r.cashappCashtag, "$");
  if (!cashtag) return null;
  // Cash App's link carries the recipient and amount but has no field for a
  // note; noteSupported tells the UI not to promise one.
  return { app: "cashapp", kind: "link", url: `https://cash.app/$${encodeURIComponent(cashtag)}/${amount}`, noteSupported: false };
}

function zelleOption(r: RecipientHandles, amount: string): HandoffOption | null {
  // Zelle lives inside each bank's own app, so there is nothing to link to.
  // The payer gets the contact and amount to copy. The account email is never
  // used as a fallback: Zelle only works with what the person registered.
  const contact = handle(r.zelleContact) ?? handle(r.phoneE164);
  if (!contact) return null;
  return { app: "zelle", kind: "copy", contact, amountText: amount };
}

/**
 * Every way to pay this recipient, their preferred app first, then Venmo,
 * Cash App, Zelle. Apps they haven't set up are left out; with no handles at
 * all the list is empty and the UI asks them to add one.
 */
export function buildHandoffOptions(input: {
  recipient: RecipientHandles;
  amountCents: number;
  groupName: string;
}): HandoffOption[] {
  const amount = amountFor(input.amountCents);
  const note = buildPaymentNote(input.groupName);
  const byApp: Record<PaymentApp, HandoffOption | null> = {
    venmo: venmoOption(input.recipient, amount, note),
    cashapp: cashAppOption(input.recipient, amount),
    zelle: zelleOption(input.recipient, amount),
  };

  const preferred = DEFAULT_ORDER.find((app) => app === input.recipient.preferredPaymentApp);
  const order = preferred ? [preferred, ...DEFAULT_ORDER.filter((app) => app !== preferred)] : DEFAULT_ORDER;
  return order.map((app) => byApp[app]).filter((option): option is HandoffOption => option !== null);
}

/**
 * The payee's side: a Venmo request to the person who owes them. Only with a
 * username; Venmo has no request form for a bare phone number. No settlement
 * is recorded for a request, it's a nudge, so this only builds the link.
 */
export function buildVenmoRequestLink(input: {
  payerVenmoUsername: string | null;
  amountCents: number;
  groupName: string;
}): string | null {
  const amount = amountFor(input.amountCents);
  const username = handle(input.payerVenmoUsername, "@");
  if (!username) return null;
  return venmoUserLink(username, "charge", amount, buildPaymentNote(input.groupName));
}
