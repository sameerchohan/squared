import { z } from "zod";
import { db } from "@/db";
import { requireUserId } from "@/server/auth";
import { requireWritableGroupMember } from "@/server/authz";
import { apiHandler, ApiError } from "@/server/errors";
import { loadGroupSettings } from "@/server/group-settings";
import { configureLink, getOrCreateLink, LINK_DURATIONS, resetLink } from "@/server/invite-links";
import { enforceRateLimit } from "@/server/rate-limit";

async function requireOwner(userId: string, groupId: string) {
  const group = await loadGroupSettings(db, groupId);
  if (group.createdBy !== userId) throw new ApiError(403, "Only the group's creator can change its invite link.");
}

/** Any member: the group's current shareable link, made if there isn't a usable one. */
export const POST = apiHandler(async (_req, ctx: RouteContext<"/api/groups/[groupId]/invite-link">) => {
  const userId = await requireUserId();
  const { groupId } = await ctx.params;
  await requireWritableGroupMember(userId, groupId);
  enforceRateLimit(`invite-link:${userId}`, 30, 60_000);
  return Response.json(await getOrCreateLink(groupId, userId));
});

const configSchema = z
  .strictObject({
    duration: z.enum(Object.keys(LINK_DURATIONS) as [keyof typeof LINK_DURATIONS, ...(keyof typeof LINK_DURATIONS)[]]).optional(),
    maxUses: z.number().int().min(1).max(50).optional(),
  })
  .refine((b) => b.duration !== undefined || b.maxUses !== undefined, { message: "Nothing to change." });

/** Creator: how long the link lasts and how many people can use it. */
export const PATCH = apiHandler(async (req, ctx: RouteContext<"/api/groups/[groupId]/invite-link">) => {
  const userId = await requireUserId();
  const { groupId } = await ctx.params;
  await requireWritableGroupMember(userId, groupId);
  await requireOwner(userId, groupId);
  return Response.json(await configureLink(groupId, userId, configSchema.parse(await req.json())));
});

/** Creator: the current link stops working immediately. */
export const DELETE = apiHandler(async (_req, ctx: RouteContext<"/api/groups/[groupId]/invite-link">) => {
  const userId = await requireUserId();
  const { groupId } = await ctx.params;
  await requireWritableGroupMember(userId, groupId);
  await requireOwner(userId, groupId);
  await resetLink(groupId);
  return Response.json({ ok: true });
});
