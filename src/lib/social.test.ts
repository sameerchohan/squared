import { describe, expect, it } from "vitest";
import {
  INVITATION_TTL_DAYS,
  canRespond,
  effectiveInvitationStatus,
  invitationShareCounts,
  normalizeEmail,
  orderPair,
  splitEmails,
} from "./social";

describe("normalizeEmail", () => {
  it("trims and lowercases", () => {
    expect(normalizeEmail("  Jay@Gmail.COM \n")).toBe("jay@gmail.com");
  });
  it("keeps Gmail dots and plus-tags, which can be different inboxes", () => {
    expect(normalizeEmail("j.ay+trip@gmail.com")).toBe("j.ay+trip@gmail.com");
  });
});

describe("splitEmails", () => {
  it("splits on commas, semicolons, spaces and newlines, and de-duplicates", () => {
    expect(splitEmails("a@x.co, B@x.co; c@x.co\n d@x.co  a@x.co")).toEqual({
      emails: ["a@x.co", "b@x.co", "c@x.co", "d@x.co"],
      invalid: [],
    });
  });
  it("pulls an address out of a 'Name <email>' paste", () => {
    expect(splitEmails("Jay Patel <jay@x.co>, priya@x.co").emails).toEqual(["jay@x.co", "priya@x.co"]);
  });
  it("reports what isn't an email", () => {
    expect(splitEmails("jay@x.co, not-an-email, @x.co, a@b")).toEqual({ emails: ["jay@x.co"], invalid: ["not-an-email", "@x.co", "a@b"] });
  });
  it("handles nothing", () => {
    expect(splitEmails("  , \n ")).toEqual({ emails: [], invalid: [] });
  });
});

describe("orderPair", () => {
  it("puts the lower id first, whichever way round it's asked", () => {
    expect(orderPair("b", "a")).toEqual(["a", "b"]);
    expect(orderPair("a", "b")).toEqual(["a", "b"]);
  });
  it("refuses a pair with itself", () => {
    expect(() => orderPair("a", "a")).toThrow();
  });
});

describe("invitations", () => {
  const now = new Date("2026-12-18T12:00:00Z");
  const days = (n: number) => new Date(now.getTime() + n * 86_400_000);

  it("lasts 14 days", () => {
    expect(INVITATION_TTL_DAYS).toBe(14);
  });

  it("reads a pending invite past its expiry as expired", () => {
    expect(effectiveInvitationStatus({ status: "pending", expiresAt: days(-1) }, now)).toBe("expired");
    expect(effectiveInvitationStatus({ status: "pending", expiresAt: days(1) }, now)).toBe("pending");
    expect(effectiveInvitationStatus({ status: "accepted", expiresAt: days(-1) }, now)).toBe("accepted");
  });

  it("can only be answered while pending and unexpired", () => {
    expect(canRespond({ status: "pending", expiresAt: days(1) }, now)).toBe(true);
    for (const status of ["accepted", "declined", "canceled", "suppressed"]) {
      expect(canRespond({ status, expiresAt: days(1) }, now), status).toBe(false);
    }
    expect(canRespond({ status: "pending", expiresAt: days(-1) }, now)).toBe(false);
  });

  it("counts an invitee's share only while the invite is pending or accepted", () => {
    expect(invitationShareCounts({ status: "pending", expiresAt: days(1) }, now)).toBe(true);
    expect(invitationShareCounts({ status: "accepted", expiresAt: days(-30) }, now)).toBe(true);
    for (const status of ["declined", "canceled", "suppressed"]) {
      expect(invitationShareCounts({ status, expiresAt: days(1) }, now), status).toBe(false);
    }
    // Expired without an answer: the payer covers it, the same as a decline.
    expect(invitationShareCounts({ status: "pending", expiresAt: days(-1) }, now)).toBe(false);
  });
});
