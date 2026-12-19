/** "$12.34" / "-$0.05" from integer cents. Display only — money stays in cents. */
export function formatCents(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  const dollars = Math.floor(abs / 100);
  const remainder = String(abs % 100).padStart(2, "0");
  return `${sign}$${dollars}.${remainder}`;
}

/**
 * Parse a user-typed dollar amount ("12.34") into integer cents, or null if
 * it isn't a valid amount with at most 2 decimal places. The only place a
 * decimal representation is ever converted.
 */
export function parseDollarsToCents(input: string): number | null {
  const trimmed = input.trim();
  if (!/^\d+(\.\d{1,2})?$/.test(trimmed)) return null;
  const [dollars, decimals = ""] = trimmed.split(".");
  return Number(dollars) * 100 + Number(decimals.padEnd(2, "0") || "0");
}

/**
 * Several amounts in one field: "15+2+7", or "15 2 7", meaning 24.00.
 *
 * Nobody sitting at a table wants to add up their own entree, side and drink
 * before they can type them in. Blank means zero. A trailing or doubled
 * separator is ignored rather than rejected, because it is what a
 * half-finished "15+" looks like while somebody is still typing.
 *
 * Commas are deliberately not separators: "1,234.56" is one amount, not two.
 */
export function parseMoneySum(input: string): number | null {
  const parts = input.split(/[+\s]+/).filter((part) => part !== "");
  let total = 0;
  for (const part of parts) {
    const cents = parseDollarsToCents(part);
    if (cents === null) return null;
    total += cents;
  }
  return total;
}

/** How many amounts were actually typed, so a form can show its working. */
export function countMoneyParts(input: string): number {
  return input.split(/[+\s]+/).filter((part) => part !== "").length;
}

/**
 * The largest amount Squared accepts for an expense or a settlement, in
 * cents: $999,999.99. The same limit the request schemas apply.
 */
export const MAX_AMOUNT_CENTS = 99_999_999;

/**
 * "12.50" from 1250: a bare decimal with no currency symbol, for the places
 * that want a number rather than a display string (a payment link's amount,
 * a bank app's amount field). Built with integer division so no float ever
 * touches the value.
 */
export function centsToDecimal(cents: number): string {
  if (!Number.isSafeInteger(cents) || cents < 0) {
    throw new RangeError(`Not a non-negative whole number of cents: ${cents}`);
  }
  const dollars = Math.floor(cents / 100);
  const remainder = String(cents % 100).padStart(2, "0");
  return `${dollars}.${remainder}`;
}

/** "just now", "5m ago", "3h ago", "2d ago", "4w ago", from an ISO time. */
export function timeAgo(iso: string, now: number = Date.now()): string {
  const s = Math.max(0, Math.floor((now - new Date(iso).getTime()) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 86400 * 7) return `${Math.floor(s / 86400)}d ago`;
  return `${Math.floor(s / (86400 * 7))}w ago`;
}
