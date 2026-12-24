/**
 * Whether a member can be removed from a group. Extracted so the rule is
 * testable on its own: removing someone mid-debt would erase the record of
 * what they owe, and removing someone who paid for an expense would orphan
 * that expense's payer reference.
 */
export const PENDING_CONFIRMATION_REASON = "Resolve the pending payment first.";

export const PICK_NEW_OWNER_REASON = "Pick who'll own the group before you leave.";

/**
 * `archive`: the last member is leaving, so the group is archived as they go
 * rather than left behind with nobody in it.
 */
export type RemovalCheck = { ok: true; archive: boolean } | { ok: false; reason: string };

export function canRemoveMember(input: {
  actorId: string;
  targetId: string;
  groupCreatedBy: string;
  targetNetCents: number;
  targetPaidExpenseCount: number;
  memberCount: number;
  /**
   * Whether the target is payer or payee on a payment-app settlement still
   * awaiting the payee's confirmation. Their balance already reads as if it
   * were paid, but nobody has confirmed the money arrived, so removing them
   * would leave a claim nobody in the group can resolve.
   */
  targetHasPendingConfirmation: boolean;
  /**
   * When the owner leaves a group with others still in it, who takes over:
   * an id, and whether it's another current member. Ignored otherwise.
   */
  newOwnerId?: string | null;
  newOwnerIsMember?: boolean;
}): RemovalCheck {
  const leavingSelf = input.actorId === input.targetId;
  const lastMember = input.memberCount <= 1;

  if (!leavingSelf && input.groupCreatedBy !== input.actorId) {
    return { ok: false, reason: "Only the group's owner can remove other members." };
  }
  if (input.targetHasPendingConfirmation) {
    return { ok: false, reason: PENDING_CONFIRMATION_REASON };
  }
  if (input.targetNetCents !== 0) {
    return { ok: false, reason: "Settle up before leaving or removing someone." };
  }
  // The last one out takes the group with them, into the archive, so their
  // expenses stay attached to a group that still exists.
  if (lastMember) {
    return leavingSelf ? { ok: true, archive: true } : { ok: false, reason: "A group needs at least one member." };
  }
  if (input.targetPaidExpenseCount > 0) {
    return {
      ok: false,
      reason: "They paid for expenses here, so their record has to stay.",
    };
  }
  // A group is never left without an owner.
  if (leavingSelf && input.groupCreatedBy === input.targetId) {
    if (!input.newOwnerId || input.newOwnerId === input.targetId || !input.newOwnerIsMember) {
      return { ok: false, reason: PICK_NEW_OWNER_REASON };
    }
  }
  return { ok: true, archive: false };
}
