import { z } from "zod";
import { db } from "@/db";
import { expenseGuestShares, expenses, expenseShares } from "@/db/schema";
import { requireUserId } from "@/server/auth";
import { requireGroupMember, requireWritableGroupMember } from "@/server/authz";
import { apiHandler } from "@/server/errors";
import { loadExpenses } from "@/server/group-data";
import { resolveSplit, splitSchema } from "@/server/expense-split";

const createExpenseSchema = z.object({
  description: z.string().trim().min(1).max(200),
  // Same ceiling the edit route enforces, so an expense cannot be created
  // in a shape it could never be corrected into.
  amountCents: z.number().int().positive().max(99_999_999),
  // Defaults to the signed-in user; letting it be set supports "Alice paid
  // but Bob is logging it".
  paidBy: z.uuid().optional(),
  split: splitSchema,
});

export const POST = apiHandler(
  async (req, ctx: RouteContext<"/api/groups/[groupId]/expenses">) => {
    const userId = await requireUserId();
    const { groupId } = await ctx.params;
    await requireWritableGroupMember(userId, groupId);

    const body = createExpenseSchema.parse(await req.json());
    const paidBy = body.paidBy ?? userId;

    const { shares, guests, splitType, amountCents, itemization } =
      await resolveSplit(
      groupId,
      paidBy,
      body.amountCents,
      body.split
    );
    // An itemised bill adds itself up on the server, so what the browser
    // thought the total was never gets stored.
    const total = amountCents ?? body.amountCents;

    const expense = await db.transaction(async (tx) => {
      const [created] = await tx
        .insert(expenses)
        .values({
          groupId,
          paidBy,
          description: body.description,
          amountCents: total,
          splitType,
          itemization,
        })
        .returning();
      await tx.insert(expenseShares).values(
        shares.map((s) => ({
          expenseId: created.id,
          userId: s.userId,
          owedCents: s.owedCents,
          shareCount: s.shareCount,
          coveredBy: s.coveredBy,
          invitationId: s.invitationId ?? null,
        }))
      );
      if (guests.length > 0) {
        await tx.insert(expenseGuestShares).values(
          guests.map((g) => ({
            expenseId: created.id,
            guestId: g.guestId,
            sponsorUserId: g.sponsorUserId,
          }))
        );
      }
      return created;
    });

    return Response.json({ expense, shares, guests }, { status: 201 });
  }
);

export const GET = apiHandler(
  async (_req, ctx: RouteContext<"/api/groups/[groupId]/expenses">) => {
    const userId = await requireUserId();
    const { groupId } = await ctx.params;
    await requireGroupMember(userId, groupId);
    return Response.json({ expenses: await loadExpenses(groupId) });
  }
);
