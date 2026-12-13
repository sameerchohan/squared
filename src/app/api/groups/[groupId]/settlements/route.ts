import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { settlements, users, type PaymentApp } from "@/db/schema";
import { achGrossUp } from "@/lib/ach-fee";
import { MAX_AMOUNT_CENTS } from "@/lib/format";
import { APP_NAMES, hasHandleFor } from "@/lib/payment-handles";
import { buildHandoffOptions } from "@/lib/payment-links";
import { canUse } from "@/lib/settlement-modes";
import { validateSettlement } from "@/lib/settlement-rules";
import { requireUserId } from "@/server/auth";
import { requireGroupMember, requireWritableGroupMember } from "@/server/authz";
import { appUrl } from "@/server/config";
import { apiHandler, ApiError, isUniqueViolation } from "@/server/errors";
import { stripePaymentsEnabled } from "@/server/features";
import { loadSettlements } from "@/server/group-data";
import { groupNetBalances } from "@/server/group-integrity";
import { loadGroupSettings, OPTION_FOR_METHOD, OPTION_LABEL } from "@/server/group-settings";
import { enforceRateLimit } from "@/server/rate-limit";
import { notifyPaymentClaim } from "@/server/settlement-notify";
import { getStripe } from "@/server/stripe";

const createSettlementSchema = z
  .object({
    toUser: z.uuid(),
    amountCents: z.number().int().positive().max(MAX_AMOUNT_CENTS),
    // How the money moves, and so who vouches for it:
    //  - "stripe": an ACH bank transfer through Stripe (dev only); the
    //    webhook confirms it. The default, so an older client that sends no
    //    method keeps meaning what it always meant.
    //  - "cash": the group's Trust mode; recorded paid on the payer's word.
    //  - "payment_app": handed off to Venmo, Cash App or Zelle; counts once
    //    the payee confirms it arrived.
    method: z.enum(["stripe", "cash", "payment_app"]).default("stripe"),
    paymentApp: z.enum(["venmo", "cashapp", "zelle"]).optional(),
  })
  .refine((b) => (b.method === "payment_app") === (b.paymentApp !== undefined), {
    message: "Say which app the payment goes through, and only for a payment-app payment.",
    path: ["paymentApp"],
  });

/** An open payment-app claim this payer already has with this payee. */
async function openClaim(groupId: string, fromUser: string, toUser: string) {
  const [open] = await db
    .select({ id: settlements.id, name: users.name })
    .from(settlements)
    .innerJoin(users, eq(users.id, settlements.toUser))
    .where(
      and(
        eq(settlements.groupId, groupId),
        eq(settlements.fromUser, fromUser),
        eq(settlements.toUser, toUser),
        eq(settlements.status, "awaiting_confirmation")
      )
    )
    .limit(1);
  return open ?? null;
}

function alreadyOpen(name: string, settlementId: string) {
  return new ApiError(
    409,
    `You already have a payment to ${name} waiting for them to confirm. Finish or cancel that one first.`,
    { settlementId }
  );
}

/**
 * Starts a settlement. Every method goes through the same steps inside one
 * transaction, serialized per group by an advisory lock: the group has to
 * allow the method, and the amount is validated against balances recomputed
 * right there, so two concurrent requests can't each validate against the
 * same balance and together overpay a debt. Then:
 *
 *  - cash: recorded succeeded. Nothing else happens.
 *  - payment_app: recorded awaiting_confirmation, which holds the debt; the
 *    response carries the hand-off (the link or the details to copy) and the
 *    payee is emailed after the response.
 *  - stripe: recorded pending with the fee the payer pays on top, and a
 *    Checkout session is opened after commit.
 */
export const POST = apiHandler(
  async (req, ctx: RouteContext<"/api/groups/[groupId]/settlements">) => {
    const userId = await requireUserId();
    const { groupId } = await ctx.params;
    await requireWritableGroupMember(userId, groupId);
    enforceRateLimit(`settle:${userId}`, 10, 60_000);

    const body = createSettlementSchema.parse(await req.json());
    const { toUser, amountCents, method } = body;
    const paymentApp = body.paymentApp as PaymentApp | undefined;
    const stripeAvailable = stripePaymentsEnabled();

    // Checked before the transaction so a prod request never takes the
    // group's lock for a payment that can't be made. getStripe() refuses
    // too, but only after the settlement row would have been inserted.
    if (method === "stripe" && !stripeAvailable) {
      throw new ApiError(409, "Bank transfers aren't available here.");
    }

    let settlement;
    try {
      settlement = await db.transaction(async (tx) => {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${groupId}))`);

        // The group's current settings decide what can be started now. A
        // payment already in flight isn't affected by a later change.
        const group = await loadGroupSettings(tx, groupId);
        // Checked again under the lock: archiving takes the same lock, so a
        // group archived after the check at the top can't take a payment.
        if (group.archivedAt) {
          throw new ApiError(409, "This group is archived, so it's read-only. Its creator can restore it to make changes.");
        }
        const option = OPTION_FOR_METHOD[method];
        if (!canUse(group.settings, option, { stripeAvailable })) {
          throw new ApiError(
            409,
            group.createdBy === userId
              ? `This group doesn't use ${OPTION_LABEL[option]}. You can change that in group settings.`
              : `This group doesn't use ${OPTION_LABEL[option]}. Ask ${group.ownerName} to change it in group settings.`
          );
        }

        const [recipient] = await tx
          .select({
            id: users.id,
            name: users.name,
            stripeAccountId: users.stripeAccountId,
            stripeOnboardingStatus: users.stripeOnboardingStatus,
            venmoUsername: users.venmoUsername,
            cashappCashtag: users.cashappCashtag,
            phoneE164: users.phoneE164,
            zelleContact: users.zelleContact,
            preferredPaymentApp: users.preferredPaymentApp,
          })
          .from(users)
          .where(eq(users.id, toUser))
          .limit(1);
        if (!recipient) {
          throw new ApiError(404, "That member doesn't exist");
        }
        await requireGroupMember(recipient.id, groupId);

        // Whether the debt exists is asked before whether it can be paid
        // this way, so a request that isn't owed gets that answer rather than
        // a confusing message about the recipient's setup.
        const net = await groupNetBalances(groupId, tx);
        const check = validateSettlement(net, userId, toUser, amountCents);
        if (!check.ok) {
          throw new ApiError(400, check.reason);
        }

        let feeCents: number | null = null;
        if (method === "stripe") {
          // Hard gate: funds may only be routed to a fully enabled account.
          if (recipient.stripeOnboardingStatus !== "active" || !recipient.stripeAccountId) {
            throw new ApiError(
              409,
              `${recipient.name} hasn't finished setting up bank transfers yet, so they can't receive one.`
            );
          }
          feeCents = achGrossUp(amountCents).feeCents;
        }

        if (method === "payment_app" && paymentApp) {
          if (!hasHandleFor(recipient, paymentApp)) {
            throw new ApiError(409, `${recipient.name} hasn't added ${APP_NAMES[paymentApp]} yet.`);
          }
          // One open claim per payer and payee. The unique index enforces it
          // too; asking first gives the payer the open one's id to go back to.
          const open = await tx
            .select({ id: settlements.id })
            .from(settlements)
            .where(
              and(
                eq(settlements.groupId, groupId),
                eq(settlements.fromUser, userId),
                eq(settlements.toUser, toUser),
                eq(settlements.status, "awaiting_confirmation")
              )
            )
            .limit(1);
          if (open[0]) throw alreadyOpen(recipient.name, open[0].id);
        }

        const [created] = await tx
          .insert(settlements)
          .values({
            groupId,
            fromUser: userId,
            toUser,
            amountCents,
            method,
            paymentApp: paymentApp ?? null,
            feeCents,
            // Trust has already happened by the time it's recorded. A
            // payment-app payment waits for its payee; Stripe for its webhook.
            status:
              method === "cash"
                ? "succeeded"
                : method === "payment_app"
                  ? "awaiting_confirmation"
                  : "pending",
          })
          .returning();

        return { ...created, recipient, groupName: group.name };
      });
    } catch (error) {
      // The index caught a claim the check above didn't see, from a writer
      // that didn't take the lock. Same answer as the check gives.
      if (method === "payment_app" && isUniqueViolation(error)) {
        const open = await openClaim(groupId, userId, toUser);
        if (open) throw alreadyOpen(open.name, open.id);
      }
      throw error;
    }

    if (method === "cash") {
      return Response.json({ settlementId: settlement.id, checkoutUrl: null }, { status: 201 });
    }

    if (method === "payment_app" && paymentApp) {
      const handoff = buildHandoffOptions({
        recipient: settlement.recipient,
        amountCents,
        groupName: settlement.groupName,
      }).find((option) => option.app === paymentApp);
      notifyPaymentClaim(settlement.id);
      return Response.json({ settlementId: settlement.id, handoff: handoff ?? null }, { status: 201 });
    }

    // Stripe is called outside the transaction: holding a DB transaction open
    // across a network call would pin the advisory lock to a third party's
    // latency.
    const feeCents = settlement.feeCents ?? 0;
    let checkoutUrl: string;
    try {
      const session = await getStripe().checkout.sessions.create(
        {
          mode: "payment",
          // Expire quickly so an abandoned checkout releases the debt back
          // into the group's balances instead of holding it for a day.
          expires_at: Math.floor(Date.now() / 1000) + 30 * 60,
          client_reference_id: settlement.id,
          metadata: { settlementId: settlement.id, groupId },
          // US bank account (ACH) only. Card payments are no longer offered;
          // old card settlements stay in history as they were.
          payment_method_types: ["us_bank_account"],
          payment_method_options: {
            us_bank_account: { verification_method: "automatic" },
          },
          line_items: [
            {
              quantity: 1,
              price_data: {
                currency: "usd",
                unit_amount: settlement.amountCents,
                product_data: { name: `Settle up with ${settlement.recipient.name}` },
              },
            },
            {
              quantity: 1,
              price_data: {
                currency: "usd",
                unit_amount: feeCents,
                product_data: { name: "Bank transfer fee" },
              },
            },
          ],
          payment_intent_data: {
            // Destination charge: Squared takes the payment and Stripe routes
            // it to the recipient's connected account, minus the application
            // fee. The payer is charged debt + fee, and the fee is exactly
            // what Stripe takes from that total (lib/ach-fee.ts), so the
            // recipient receives the whole debt and the platform nets zero.
            application_fee_amount: feeCents,
            transfer_data: { destination: settlement.recipient.stripeAccountId! },
          },
          success_url: `${appUrl()}/groups/${groupId}?settled=1`,
          cancel_url: `${appUrl()}/groups/${groupId}?canceled=1`,
        },
        // Retrying this request can never create a second charge.
        { idempotencyKey: `settlement-${settlement.id}` }
      );

      await db
        .update(settlements)
        .set({ stripeCheckoutSessionId: session.id, updatedAt: new Date() })
        .where(eq(settlements.id, settlement.id));

      checkoutUrl = session.url ?? "";
    } catch (error) {
      // Release the debt immediately rather than leaving a pending
      // settlement that no webhook will ever resolve.
      await db
        .update(settlements)
        .set({ status: "failed", updatedAt: new Date() })
        .where(eq(settlements.id, settlement.id));
      throw error;
    }

    return Response.json({ settlementId: settlement.id, checkoutUrl, feeCents }, { status: 201 });
  }
);

export const GET = apiHandler(
  async (_req, ctx: RouteContext<"/api/groups/[groupId]/settlements">) => {
    const userId = await requireUserId();
    const { groupId } = await ctx.params;
    await requireGroupMember(userId, groupId);

    return Response.json({ settlements: await loadSettlements(groupId) });
  }
);
