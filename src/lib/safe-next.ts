/**
 * Where to go after signing in, from a ?next= parameter. Only a join link or
 * a group page in this app; anything else, including other sites and
 * protocol-relative "//evil.com", falls back to the dashboard.
 */
export function safeNext(value: string | null | undefined): string {
  if (!value) return "/";
  if (/^\/join\/[A-Za-z0-9_-]{32}$/.test(value)) return value;
  if (/^\/groups\/[0-9a-f-]{36}$/.test(value)) return value;
  return "/";
}

/** The current page's ?next=, read in the browser. */
export function nextFromLocation(): string {
  if (typeof window === "undefined") return "/";
  return safeNext(new URLSearchParams(window.location.search).get("next"));
}
