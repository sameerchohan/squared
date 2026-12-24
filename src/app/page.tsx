import { redirect } from "next/navigation";
import { getSessionUserId } from "@/server/auth";
import { ApiError } from "@/server/errors";
import { listFriends } from "@/server/friends";
import { loadDashboard, type Dashboard } from "@/server/group-data";
import { DashboardView } from "./dashboard-view";

/**
 * Rendered on the server with the user's groups already in the HTML, rather
 * than arriving empty and fetching them once its JavaScript has loaded.
 */
export default async function HomePage({
  searchParams,
}: {
  searchParams: Promise<{ stripe?: string | string[]; deleted?: string | string[]; with?: string | string[] }>;
}) {
  const userId = await getSessionUserId();
  if (!userId) redirect("/login");

  let initial: Dashboard;
  try {
    initial = await loadDashboard(userId);
  } catch (error) {
    // A valid session for an account that no longer exists.
    if (error instanceof ApiError && error.status === 401) redirect("/login");
    throw error;
  }

  const { stripe, deleted, with: withId } = await searchParams;
  // Only a deployment with Stripe on has an onboarding flow to return from.
  const stripeReturn =
    initial.features.stripePayments && (stripe === "return" || stripe === "refresh")
      ? stripe
      : null;

  // Rendered as plain text, so nothing in the parameter can do anything.
  const deletedName = typeof deleted === "string" ? deleted.slice(0, 100) : null;
  // "Start a group with…" from the Friends page: only ever one of their own
  // friends, looked up here, so the parameter can't name anyone else.
  const startWith =
    typeof withId === "string" ? ((await listFriends(userId)).find((f) => f.id === withId) ?? null) : null;
  return (
    <DashboardView
      initial={initial}
      stripeReturn={stripeReturn}
      deletedName={deletedName}
      startWith={startWith && { id: startWith.id, name: startWith.name }}
    />
  );
}
