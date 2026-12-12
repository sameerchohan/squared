import { redirect } from "next/navigation";
import { getSessionUserId } from "@/server/auth";
import { ApiError } from "@/server/errors";
import { loadDashboard, type Dashboard } from "@/server/group-data";
import { DashboardView } from "./dashboard-view";

/**
 * Rendered on the server with the user's groups already in the HTML, rather
 * than arriving empty and fetching them once its JavaScript has loaded.
 */
export default async function HomePage({
  searchParams,
}: {
  searchParams: Promise<{ stripe?: string | string[] }>;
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

  const { stripe } = await searchParams;
  // Only a deployment with Stripe on has an onboarding flow to return from.
  const stripeReturn =
    initial.features.stripePayments && (stripe === "return" || stripe === "refresh")
      ? stripe
      : null;

  return <DashboardView initial={initial} stripeReturn={stripeReturn} />;
}
