import { sql } from "drizzle-orm";
import { expenseShares } from "@/db/schema";

/**
 * The one filter for "this share counts toward balances", used by every
 * query that turns expenses into what people owe. A share held for someone
 * invited but not yet joined counts while they might still join (invite
 * pending and unexpired) or once they have (accepted). If they declined, were
 * uninvited, or let it lapse, it doesn't: the payer covers it until the
 * expense is re-split, and nobody owes for someone who never joined.
 */
export function shareCountsFilter() {
  return sql`(${expenseShares.invitationId} IS NULL OR EXISTS (
    SELECT 1 FROM group_invitations gi
    WHERE gi.id = ${expenseShares.invitationId}
      AND (gi.status = 'accepted' OR (gi.status = 'pending' AND gi.expires_at > now()))
  ))`;
}
