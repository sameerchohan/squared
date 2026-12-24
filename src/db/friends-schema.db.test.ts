import { readFileSync } from "node:fs";
import { sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/db";
import { expenseShares, friendships, groupInvitations, groupInviteLinks, groups, users } from "@/db/schema";
import { orderPair } from "@/lib/social";
import { hashInviteCode } from "@/server/invite-codes";
import { makeExpense, makeGroup, makeUser, resetDb, violatedConstraint } from "@/test/db";

beforeEach(resetDb);

const inDays = (n: number) => new Date(Date.now() + n * 86_400_000);

describe("friendships", () => {
  it("stores a pair once, lower id first", async () => {
    const a = await makeUser();
    const b = await makeUser();
    const [low, high] = orderPair(a.id, b.id);
    await db.insert(friendships).values({ userLowId: low, userHighId: high, status: "accepted", source: "shared_group", acceptedAt: new Date() });
    expect(
      await violatedConstraint(
        db.insert(friendships).values({ userLowId: high, userHighId: low, status: "accepted", source: "shared_group", acceptedAt: new Date() })
      )
    ).toBe("friendships_ordered_pair_check");
  });

  it("refuses a request without a sender, and an automatic friendship that pends", async () => {
    const [low, high] = orderPair((await makeUser()).id, (await makeUser()).id);
    expect(await violatedConstraint(db.insert(friendships).values({ userLowId: low, userHighId: high, status: "pending", source: "request" }))).toBe(
      "friendships_request_shape_check"
    );
    expect(await violatedConstraint(db.insert(friendships).values({ userLowId: low, userHighId: high, status: "pending", source: "shared_group" }))).toBe(
      "friendships_request_shape_check"
    );
  });

  it("records when a friendship was accepted, exactly when it is", async () => {
    const [low, high] = orderPair((await makeUser()).id, (await makeUser()).id);
    expect(
      await violatedConstraint(db.insert(friendships).values({ userLowId: low, userHighId: high, status: "accepted", source: "request", requestedBy: low }))
    ).toBe("friendships_accepted_at_check");
  });
});

describe("group invitations", () => {
  it("allows one pending invite per group and address, and a new one once it's answered", async () => {
    const owner = await makeUser();
    const group = await makeGroup(owner.id, []);
    const invite = { groupId: group.id, inviterId: owner.id, inviteeEmail: "jay@x.co", expiresAt: inDays(14) };
    const [first] = await db.insert(groupInvitations).values(invite).returning();
    expect(await violatedConstraint(db.insert(groupInvitations).values(invite))).toBe("group_invitations_one_pending_idx");
    await db.update(groupInvitations).set({ status: "declined", respondedAt: new Date() }).where(sql`id = ${first.id}`);
    await expect(db.insert(groupInvitations).values(invite)).resolves.toBeDefined();
  });

  it("only stores normalized addresses", async () => {
    const owner = await makeUser();
    const group = await makeGroup(owner.id, []);
    for (const bad of ["Jay@x.co", " jay@x.co", "no-at-sign", "@x.co"]) {
      expect(
        await violatedConstraint(db.insert(groupInvitations).values({ groupId: group.id, inviteeEmail: bad, expiresAt: inDays(14) })),
        bad
      ).toBe("group_invitations_email_check");
    }
  });

  it("records a response time exactly when it was answered", async () => {
    const owner = await makeUser();
    const group = await makeGroup(owner.id, []);
    expect(
      await violatedConstraint(db.insert(groupInvitations).values({ groupId: group.id, inviteeEmail: "a@x.co", status: "accepted", expiresAt: inDays(1) }))
    ).toBe("group_invitations_responded_check");
    expect(
      await violatedConstraint(db.insert(groupInvitations).values({ groupId: group.id, inviteeEmail: "a@x.co", respondedAt: new Date(), expiresAt: inDays(1) }))
    ).toBe("group_invitations_responded_check");
  });

  it("goes when its group goes, and leaves an expense share that pointed at it uncounted", async () => {
    const owner = await makeUser();
    const friend = await makeUser();
    const group = await makeGroup(owner.id, []);
    const [inv] = await db.insert(groupInvitations).values({ groupId: group.id, inviteeEmail: friend.email, inviteeUserId: friend.id, expiresAt: inDays(14) }).returning();
    const expense = await makeExpense(group.id, owner.id, { [owner.id]: 500 });
    await db.insert(expenseShares).values({ expenseId: expense.id, userId: friend.id, owedCents: 500, invitationId: inv.id });
    await db.delete(groupInvitations).where(sql`id = ${inv.id}`);
    const [share] = await db.select().from(expenseShares).where(sql`user_id = ${friend.id}`);
    expect(share.invitationId).toBeNull();
  });
});

describe("invite links", () => {
  it("allows one active link per group; a reset link can be replaced", async () => {
    const owner = await makeUser();
    const group = await makeGroup(owner.id, []);
    const link = (code: string) => ({ groupId: group.id, createdBy: owner.id, codeHash: hashInviteCode(code), codeCiphertext: "x", expiresAt: inDays(7) });
    const [first] = await db.insert(groupInviteLinks).values(link("one")).returning();
    expect(await violatedConstraint(db.insert(groupInviteLinks).values(link("two")))).toBe("group_invite_links_one_active_idx");
    await db.update(groupInviteLinks).set({ revokedAt: new Date() }).where(sql`id = ${first.id}`);
    await expect(db.insert(groupInviteLinks).values(link("two"))).resolves.toBeDefined();
  });

  it("refuses a raw code where the hash goes, and use counts past the limit", async () => {
    const owner = await makeUser();
    const group = await makeGroup(owner.id, []);
    expect(
      await violatedConstraint(db.insert(groupInviteLinks).values({ groupId: group.id, codeHash: "raw-code-not-a-hash", codeCiphertext: "x", expiresAt: inDays(7) }))
    ).toBe("group_invite_links_hash_check");
    expect(
      await violatedConstraint(
        db.insert(groupInviteLinks).values({ groupId: group.id, codeHash: hashInviteCode("x"), codeCiphertext: "x", expiresAt: inDays(7), maxUses: 5, useCount: 6 })
      )
    ).toBe("group_invite_links_uses_check");
  });
});

describe("new columns", () => {
  it("default to inviting from anyone, and refuse other settings", async () => {
    const u = await makeUser();
    expect(u.invitePrivacy).toBe("anyone");
    expect(await violatedConstraint(db.update(users).set({ invitePrivacy: "nobody" }).where(sql`id = ${u.id}`))).toBe("users_invite_privacy_check");
  });

  it("keep a group emoji short", async () => {
    const owner = await makeUser();
    const group = await makeGroup(owner.id, [], { emoji: "🏳️‍🌈" });
    expect(group.emoji).toBe("🏳️‍🌈");
    expect(await violatedConstraint(db.update(groups).set({ emoji: "x".repeat(17) }).where(sql`id = ${group.id}`))).toBe("groups_emoji_check");
  });
});

describe("the friendship backfill in migration 0010", () => {
  const backfill = readFileSync("drizzle/0010_friends_and_invites.sql", "utf8").split("-- Backfill:")[1].split("\n").slice(2).join("\n");

  it("makes everyone who shares a live group friends, once, however often it runs", async () => {
    const [a, b, c, d] = [await makeUser(), await makeUser(), await makeUser(), await makeUser()];
    await makeGroup(a.id, [b.id, c.id]); // a-b, a-c, b-c
    await makeGroup(a.id, [b.id]); // a-b again: still one row
    const gone = await makeGroup(c.id, [d.id]); // deleted: no c-d
    await db.update(groups).set({ deletedAt: new Date() }).where(sql`id = ${gone.id}`);

    await db.execute(sql.raw(backfill));
    await db.execute(sql.raw(backfill));
    const rows = await db.select().from(friendships);
    const pairs = rows.map((r) => [r.userLowId, r.userHighId].sort().join("+")).sort();
    const expected = [orderPair(a.id, b.id), orderPair(a.id, c.id), orderPair(b.id, c.id)].map((p) => p.join("+")).sort();
    expect(pairs).toEqual(expected);
    expect(rows.every((r) => r.status === "accepted" && r.source === "shared_group" && r.acceptedAt)).toBe(true);
  });

  it("does nothing for someone alone in a group", async () => {
    await makeGroup((await makeUser()).id, []);
    await db.execute(sql.raw(backfill));
    expect(await db.select().from(friendships)).toEqual([]);
  });
});
