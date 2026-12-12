import { z } from "zod";
import { db } from "@/db";
import { groupMembers, groups } from "@/db/schema";
import { requireUserId } from "@/server/auth";
import { apiHandler } from "@/server/errors";
import { loadGroupsForUser } from "@/server/group-data";
import { settingsFromRequest, settlementOptionsSchema } from "@/server/group-settings";

const createGroupSchema = z.object({
  name: z.string().trim().min(1).max(100),
  // How members will settle up. Optional so an older client that sends only
  // a name still works; it gets the default a new group starts with.
  settlementOptions: settlementOptionsSchema.optional(),
});

export const POST = apiHandler(async (req) => {
  const userId = await requireUserId();
  const { name, settlementOptions } = createGroupSchema.parse(await req.json());
  // New groups default to Payment app: real money moves through apps people
  // already use, confirmed by the person it was sent to.
  const { manualMode, achEnabled } = settingsFromRequest(settlementOptions ?? ["payment_app"]);

  const group = await db.transaction(async (tx) => {
    const [created] = await tx
      .insert(groups)
      .values({ name, createdBy: userId, manualSettlementMode: manualMode, achEnabled })
      .returning();
    await tx.insert(groupMembers).values({ groupId: created.id, userId });
    return created;
  });

  return Response.json({ group }, { status: 201 });
});

export const GET = apiHandler(async () => {
  const userId = await requireUserId();
  return Response.json({ groups: await loadGroupsForUser(userId) });
});
