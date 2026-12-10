import { NextResponse, type NextRequest } from "next/server";

/**
 * Sends a visitor with no session straight to /login, as a real HTTP
 * redirect, before the page starts rendering.
 *
 * The dashboard and group pages stream (they have loading states for in-app
 * navigation), and a redirect issued once a stream has started can only be
 * carried out by the browser after the fact, with a flash of skeleton on the
 * way. This catches the common case — no session cookie at all — up front.
 *
 * It is an optimistic check, not authorization. A cookie that is present but
 * expired or forged still reaches the page, which verifies it properly and
 * redirects from there; every API route verifies it on its own too.
 */
export function proxy(request: NextRequest) {
  return NextResponse.redirect(new URL("/login", request.url));
}

export const config = {
  // Only requests *without* a session cookie run this at all, so a signed-in
  // user's page loads never pay for it.
  matcher: [
    { source: "/", missing: [{ type: "cookie", key: "session" }] },
    { source: "/groups/:path*", missing: [{ type: "cookie", key: "session" }] },
  ],
};
