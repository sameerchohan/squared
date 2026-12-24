import { eq } from "drizzle-orm";
import { redirect } from "next/navigation";
import { db } from "@/db";
import { users } from "@/db/schema";
import { getSessionUserId } from "@/server/auth";
import { loadFeatures, loadMe } from "@/server/group-data";
import { AccountView } from "./account-view";

/**
 * Where to go back to after saving. Only a group page in this app, so the
 * parameter can't be used to send someone to another site.
 */
function safeReturn(value: string | string[] | undefined): string | null {
  return typeof value === "string" && /^\/groups\/[0-9a-f-]{36}$/.test(value) ? value : null;
}

export default async function AccountPage({
  searchParams,
}: {
  searchParams: Promise<{ return?: string | string[] }>;
}) {
  const userId = await getSessionUserId();
  if (!userId) redirect("/login");
  const me = await loadMe(userId).catch(() => null);
  if (!me) redirect("/login");

  // Your own handles, to edit. Read here rather than through a shared loader,
  // so nothing that lists users can pick them up by accident.
  const [handles] = await db
    .select({
      venmoUsername: users.venmoUsername,
      cashappCashtag: users.cashappCashtag,
      phoneE164: users.phoneE164,
      zelleContact: users.zelleContact,
      preferredPaymentApp: users.preferredPaymentApp,
      invitePrivacy: users.invitePrivacy,
    })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);

  const { return: returnTo } = await searchParams;
  return (
    <AccountView
      me={me}
      features={loadFeatures()}
      initialHandles={handles}
      initialInvitePrivacy={handles.invitePrivacy === "friends_only" ? "friends_only" : "anyone"}
      returnTo={safeReturn(returnTo)}
    />
  );
}
