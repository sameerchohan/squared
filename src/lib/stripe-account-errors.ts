/**
 * Whether a Stripe error means the connected account we have on file is not
 * reachable with the current platform key: it was created under a different
 * Stripe account (another environment, or test keys swapped for live ones),
 * or it has since been deleted.
 *
 * Stripe reports this two ways depending on the endpoint: a 403 with code
 * `account_invalid` ("The provided key does not have access to account ..."),
 * or a 404 with code `resource_missing` naming the account ("No such
 * account"). Both mean the stored id is dead weight, and that the only way
 * forward is a fresh account; anything else (network, rate limit, a real
 * misconfiguration) must not be mistaken for it, or a transient failure would
 * throw away a working account.
 */
export function isUnreachableAccountError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const { code, param, message } = error as {
    code?: unknown;
    param?: unknown;
    message?: unknown;
  };
  if (code === "account_invalid") return true;
  if (code === "resource_missing") {
    // resource_missing also covers other objects; only an account counts.
    if (param === "account") return true;
    return typeof message === "string" && /no such account/i.test(message);
  }
  return false;
}
