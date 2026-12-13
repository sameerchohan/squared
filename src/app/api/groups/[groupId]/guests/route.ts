import { z } from "zod";
import { db } from "@/db";
import { groupGuests } from "@/db/schema";
import { requireUserId } from "@/server/auth";
import { requireGroupMember, requireWritableGroupMember } from "@/server/authz";
import { apiHandler } from "@/server/errors";
import { loadGuests } from "@/server/group-data";
import { assertNameIsFree, assertSponsorIsMember } from "@/server/guests";

const createGuestSchema = z.object({
  name: z.string().trim().min(1).max(80),
  sponsorUserId: z.uuid(),
});

export const GET = apiHandler(
  async (_req, ctx: RouteContext<"/api/groups/[groupId]/guests">) => {
    const userId = await requireUserId();
    const { groupId } = await ctx.params;
    await requireGroupMember(userId, groupId);

    return Response.json({ guests: await loadGuests(groupId) });
  }
);

export const POST = apiHandler(
  async (req, ctx: RouteContext<"/api/groups/[groupId]/guests">) => {
    const userId = await requireUserId();
    const { groupId } = await ctx.params;
    await requireWritableGroupMember(userId, groupId);

    const body = createGuestSchema.parse(await req.json());
    await assertSponsorIsMember(body.sponsorUserId, groupId);
    await assertNameIsFree(groupId, body.name);

    const [guest] = await db
      .insert(groupGuests)
      .values({
        groupId,
        name: body.name,
        sponsorUserId: body.sponsorUserId,
      })
      .returning();

    return Response.json({ guest }, { status: 201 });
  }
);

