import Link from "next/link";
import { redirect } from "next/navigation";
import { SquaredMark } from "@/components/icons";
import { consumeVerifyToken } from "@/server/email-verification";

/**
 * Where the emailed link lands. The token is checked here, on the server,
 * and the page then redirects to itself without it, so the token doesn't
 * stay in the address bar, browser history, or a Referer header.
 */
export default async function VerifyEmailPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string | string[]; result?: string | string[] }>;
}) {
  const { token, result } = await searchParams;

  if (typeof token === "string") {
    redirect(`/verify-email?result=${await consumeVerifyToken(token)}`);
  }

  const verified = result === "verified";
  return (
    <main className="flex min-h-dvh items-center justify-center bg-[var(--bg)] px-5">
      <div className="w-full max-w-sm text-center">
        <SquaredMark className="mx-auto h-11 w-11" />
        <h1 className="mt-5 text-[22px] font-semibold tracking-tight">
          {verified ? "Email confirmed" : "That link didn't work"}
        </h1>
        <p className="mt-2 text-[14px] leading-relaxed text-[var(--text-muted)]">
          {verified
            ? "Thanks. Your account is all set."
            : "It may have expired, or it was for a different address. Sign in and send yourself a new one from your dashboard."}
        </p>
        <Link
          href="/"
          className="mt-6 inline-flex h-11 items-center justify-center rounded-lg bg-[var(--brand)] px-5 text-sm font-medium text-[var(--on-brand)]"
        >
          Go to Squared
        </Link>
      </div>
    </main>
  );
}
