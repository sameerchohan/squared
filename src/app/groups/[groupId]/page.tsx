import { redirect } from "next/navigation";
import { getSessionUserId } from "@/server/auth";
import { requireGroupMember } from "@/server/authz";
import { ApiError } from "@/server/errors";
import { loadGroupOverview, type GroupOverview } from "@/server/group-data";
import { GroupView } from "./group-view";

/**
 * Rendered on the server with the group's data already in the HTML. The page
 * used to arrive empty, wait for its JavaScript, and only then ask for its
 * data in seven requests, so a phone showed a skeleton for most of a second
 * on every visit. Now the first paint is the finished page.
 */
export default async function GroupPage({
  params,
}: {
  params: Promise<{ groupId: string }>;
}) {
  const { groupId } = await params;
  const userId = await getSessionUserId();
  if (!userId) redirect("/login");

  let initial: GroupOverview | null = null;
  let initialError: string | null = null;
  try {
    await requireGroupMember(userId, groupId);
    initial = await loadGroupOverview(userId, groupId);
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) redirect("/login");
    // Not a member, or no such group: the same answer the API gives, shown
    // by the page's own "isn't available" state rather than a crash page.
    if (error instanceof ApiError && error.status === 404) {
      initialError = error.message;
    } else if (isInvalidUuid(error)) {
      initialError = "Group not found";
    } else {
      throw error;
    }
  }

  return (
    <GroupView groupId={groupId} initial={initial} initialError={initialError} />
  );
}

/** A malformed id in the URL reaches Postgres as an invalid uuid. */
function isInvalidUuid(error: unknown): boolean {
  const cause = (error as { cause?: { code?: string } })?.cause;
  return (
    (error as { code?: string })?.code === "22P02" || cause?.code === "22P02"
  );
}
