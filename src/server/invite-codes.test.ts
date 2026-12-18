import { describe, expect, it } from "vitest";
import { hashInviteCode, isWellFormedCode, newInviteCode } from "./invite-codes";

describe("invite codes", () => {
  it("are 32 url-safe characters, different every time", () => {
    const codes = new Set(Array.from({ length: 200 }, () => newInviteCode().code));
    expect(codes.size).toBe(200);
    for (const c of codes) expect(isWellFormedCode(c)).toBe(true);
  });
  it("store only a SHA-256 hash, which matches the code and nothing else", () => {
    const { code, hash } = newInviteCode();
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).not.toContain(code);
    expect(hashInviteCode(code)).toBe(hash);
    expect(hashInviteCode(code + "x")).not.toBe(hash);
  });
  it("refuses anything that couldn't be a code", () => {
    for (const bad of ["", "short", "a".repeat(33), "a".repeat(31) + "/", "../../etc/passwd" + "a".repeat(16)]) {
      expect(isWellFormedCode(bad), bad).toBe(false);
    }
  });
});
