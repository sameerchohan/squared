import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { groups } from "@/db/schema";
import { requireUserId } from "@/server/auth";
import { requireWritableGroupMember } from "@/server/authz";
import { apiHandler, ApiError } from "@/server/errors";
import { loadGroupDetail } from "@/server/group-data";
import { loadGroupSettings, settingsFromRequest, settlementOptionsSchema } from "@/server/group-settings";
import { enforceRateLimit } from "@/server/rate-limit";

const settingsSchema = z.strictObject({ settlementOptions: settlementOptionsSchema });

/**
 * Changes how a group settles up. Creator only, like renaming.
 *
 * Applies to new settlements only. A payment already waiting for its payee
 * to confirm finishes under the rules it started with: switching a group to
 * Trust doesn't confirm it, and switching away from Payment app doesn't
 * cancel it. The payee still confirms or declines it as before.
 */
export const PATCH = apiHandler(
  async (req, ctx: RouteContext<"/api/groups/[groupId]/settings">) => {
    const userId = await requireUserId();
    const { groupId } = await ctx.params;
    await requireWritableGroupMember(userId, groupId);
    enforceRateLimit(`group-settings:${userId}`, 20, 60_000);

    const group = await loadGroupSettings(db, groupId);
    if (group.createdBy !== userId) {
      throw new ApiError(403, "Only the group's creator can change how the group settles up.");
    }

    const { settlementOptions } = settingsSchema.parse(await req.json());
    const { manualMode, achEnabled } = settingsFromRequest(settlementOptions);
    await db
      .update(groups)
      .set({ manualSettlementMode: manualMode, achEnabled })
      .where(eq(groups.id, groupId));

    return Response.json(await loadGroupDetail(groupId));
  }
);
