import type { Metadata } from "next";
import Link from "next/link";
import { SquaredMark } from "@/components/icons";
import { getSessionUserId } from "@/server/auth";
import { previewLink } from "@/server/invite-links";
import { JoinNow } from "./join-now";

/**
 * Where a shared invite link lands. Signed in, the page joins the group (by a
 * POST from the browser, never as a side effect of loading the URL) and moves
 * on to it. Signed out, it shows what the link is for and asks the person to
 * sign in or create an account, then brings them straight back here.
 */
/**
 * What a messaging app shows when the link is pasted: who invited you to
 * which group. It's what the page itself shows anyone holding the link, and
 * fetching it joins nobody, since joining is a POST the page's own script
 * makes. A link that no longer works says so without saying why.
 */
export async function generateMetadata({ params }: { params: Promise<{ code: string }> }): Promise<Metadata> {
  const { code } = await params;
  const preview = await previewLink(code);
  const robots = { index: false, follow: false };
  if (!preview) {
    const title = "Squared invite";
    const description = "This invite link has expired or been reset. Ask someone in the group for a new one.";
    return { title, description, robots, openGraph: { title, description, siteName: "Squared", type: "website" } };
  }
  const group = `${preview.emoji ? `${preview.emoji} ` : ""}${preview.groupName}`;
  const title = preview.inviter ? `${preview.inviter} invited you to ${group}` : `You're invited to ${group}`;
  const description = "Tap to join on Squared: split the costs, see who owes whom, and settle up.";
  return {
    title,
    description,
    robots,
    openGraph: { title, description, siteName: "Squared", type: "website" },
    twitter: { card: "summary_large_image", title, description },
  };
}

export default async function JoinPage({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  const preview = await previewLink(code);
  const userId = await getSessionUserId();
  const next = encodeURIComponent(`/join/${code}`);

  return (
    <main className="flex min-h-dvh items-center justify-center bg-[var(--bg)] px-5">
      <div className="w-full max-w-sm text-center">
        <SquaredMark className="mx-auto h-11 w-11" />
        {!preview ? (
          <>
            <h1 className="mt-5 text-[22px] font-semibold tracking-tight">This link doesn&apos;t work</h1>
            <p className="mt-2 text-[14px] leading-relaxed text-[var(--text-muted)]">
              It may have expired or been reset. Ask someone in the group for a new one.
            </p>
            <Link href="/" className="mt-6 inline-flex h-11 items-center rounded-lg bg-[var(--brand)] px-5 text-sm font-medium text-[var(--on-brand)]">
              Go to Squared
            </Link>
          </>
        ) : (
          <>
            <p className="mt-5 text-[14px] text-[var(--text-muted)]">{preview.inviter} invited you to</p>
            <h1 className="mt-1 text-[24px] font-semibold tracking-tight">
              {preview.emoji ? `${preview.emoji} ` : ""}
              {preview.groupName}
            </h1>
            <p className="mt-2 text-[14px] leading-relaxed text-[var(--text-muted)]">
              Squared keeps track of who paid for what on a trip or in a shared home, and who owes whom.
            </p>
            {userId ? (
              <JoinNow code={code} groupName={preview.groupName} />
            ) : (
              <div className="mt-6 flex flex-col gap-2">
                <Link href={`/register?next=${next}`} className="inline-flex h-11 items-center justify-center rounded-lg bg-[var(--brand)] px-5 text-sm font-medium text-[var(--on-brand)]">
                  Create an account to join
                </Link>
                <Link href={`/login?next=${next}`} className="inline-flex h-11 items-center justify-center rounded-lg border border-[var(--border-strong)] px-5 text-sm font-medium">
                  I have an account: sign in
                </Link>
              </div>
            )}
          </>
        )}
      </div>
    </main>
  );
}
