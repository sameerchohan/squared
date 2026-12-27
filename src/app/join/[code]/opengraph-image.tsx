import { ogCard, OG_SIZE } from "@/components/og-card";
import { previewLink } from "@/server/invite-links";

export const alt = "An invite to a group on Squared";
export const size = OG_SIZE;
export const contentType = "image/png";

/**
 * The picture under an invite link in a chat: who invited you to which
 * group. Emoji are left out, since the typeface has none. Nothing here that
 * the join page doesn't already show anyone holding the link.
 */
export default async function Image({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  const preview = await previewLink(code);
  if (!preview) {
    return ogCard({ title: "This invite has expired", subtitle: "Ask someone in the group for a new link." });
  }
  return ogCard({
    eyebrow: preview.inviter ? `${preview.inviter} invited you to` : "You're invited to",
    // Up to 100 characters are allowed; past 44 the card would overflow.
    title: preview.groupName.length > 44 ? `${preview.groupName.slice(0, 43).trimEnd()}…` : preview.groupName,
    subtitle: "Split the costs, see who owes whom, and settle up.",
    action: "Tap to join the group",
  });
}
