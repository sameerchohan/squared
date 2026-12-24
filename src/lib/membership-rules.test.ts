import { describe, expect, it } from "vitest";
import { canRemoveMember, PENDING_CONFIRMATION_REASON, PICK_NEW_OWNER_REASON } from "./membership-rules";

const base = {
  actorId: "owner",
  targetId: "member",
  groupCreatedBy: "owner",
  targetNetCents: 0,
  targetPaidExpenseCount: 0,
  memberCount: 3,
  targetHasPendingConfirmation: false,
};

describe("canRemoveMember", () => {
  it("lets the creator remove a settled member", () => {
    expect(canRemoveMember(base)).toEqual({ ok: true, archive: false });
  });

  it("lets anyone remove themselves", () => {
    expect(
      canRemoveMember({ ...base, actorId: "member", groupCreatedBy: "owner" })
    ).toEqual({ ok: true, archive: false });
  });

  it("stops a non-creator removing someone else", () => {
    const result = canRemoveMember({ ...base, actorId: "bystander" });
    expect(result.ok).toBe(false);
  });

  it("refuses while the member still owes money", () => {
    expect(canRemoveMember({ ...base, targetNetCents: -500 }).ok).toBe(false);
  });

  it("refuses while the member is still owed money", () => {
    // Removing a creditor would erase what the group owes them.
    expect(canRemoveMember({ ...base, targetNetCents: 500 }).ok).toBe(false);
  });

  it("refuses when the member paid for an expense", () => {
    // expenses.paid_by has no cascade; the reference would be orphaned.
    expect(canRemoveMember({ ...base, targetPaidExpenseCount: 2 }).ok).toBe(false);
  });

  describe("the last member", () => {
    const solo = { ...base, actorId: "solo", targetId: "solo", groupCreatedBy: "solo", memberCount: 1 };

    it("can leave, and the group is archived as they go, even if they paid for things", () => {
      expect(canRemoveMember({ ...solo, targetPaidExpenseCount: 4 })).toEqual({ ok: true, archive: true });
    });

    it("still can't leave a payment hanging", () => {
      expect(canRemoveMember({ ...solo, targetHasPendingConfirmation: true }).ok).toBe(false);
    });
  });

  describe("the owner leaving others behind", () => {
    const owner = { ...base, actorId: "owner", targetId: "owner" };

    it("must name another member to take over", () => {
      expect(canRemoveMember(owner)).toEqual({ ok: false, reason: PICK_NEW_OWNER_REASON });
      expect(canRemoveMember({ ...owner, newOwnerId: "owner", newOwnerIsMember: true })).toEqual({ ok: false, reason: PICK_NEW_OWNER_REASON });
      expect(canRemoveMember({ ...owner, newOwnerId: "stranger", newOwnerIsMember: false })).toEqual({ ok: false, reason: PICK_NEW_OWNER_REASON });
      expect(canRemoveMember({ ...owner, newOwnerId: "member", newOwnerIsMember: true })).toEqual({ ok: true, archive: false });
    });

    it("is told to settle up before being asked to pick anyone", () => {
      expect(canRemoveMember({ ...owner, targetNetCents: 300 })).toEqual({ ok: false, reason: "Settle up before leaving or removing someone." });
    });

    it("doesn't apply to anyone else leaving", () => {
      expect(canRemoveMember({ ...base, actorId: "member", targetId: "member" })).toEqual({ ok: true, archive: false });
    });
  });

  describe("with a payment waiting for confirmation", () => {
    const pending = { ...base, targetHasPendingConfirmation: true };

    it("refuses to remove them, even though their balance reads zero", () => {
      expect(canRemoveMember(pending)).toEqual({
        ok: false,
        reason: PENDING_CONFIRMATION_REASON,
      });
    });

    it("refuses to let them leave", () => {
      expect(canRemoveMember({ ...pending, actorId: "member" }).ok).toBe(false);
    });

    it("still answers a permission problem first", () => {
      const result = canRemoveMember({ ...pending, actorId: "bystander" });
      expect(result).toEqual({
        ok: false,
        reason: "Only the group's owner can remove other members.",
      });
    });

    it("mentions the pending payment before any balance", () => {
      expect(canRemoveMember({ ...pending, targetNetCents: -500 })).toEqual({
        ok: false,
        reason: PENDING_CONFIRMATION_REASON,
      });
    });
  });
});
