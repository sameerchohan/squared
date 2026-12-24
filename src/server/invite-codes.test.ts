import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { decryptInviteCode, encryptInviteCode, hashInviteCode, isWellFormedCode, newInviteCode } from "./invite-codes";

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

describe("stored codes", () => {
  beforeEach(() => vi.stubEnv("JWT_SECRET", "test-secret-0123456789"));
  afterEach(() => vi.unstubAllEnvs());

  it("decrypt back to the code, and never contain it", () => {
    const { code } = newInviteCode();
    const stored = encryptInviteCode(code);
    expect(stored).not.toContain(code);
    expect(decryptInviteCode(stored)).toBe(code);
  });

  it("differ every time, even for the same code", () => {
    const { code } = newInviteCode();
    expect(encryptInviteCode(code)).not.toBe(encryptInviteCode(code));
  });

  it("refuse anything tampered with, or encrypted under another secret", () => {
    const stored = encryptInviteCode(newInviteCode().code);
    const [iv, tag, body] = stored.split(".");
    const flipped = body.slice(0, -2) + (body.endsWith("A") ? "BA" : "AA");
    expect(decryptInviteCode([iv, tag, flipped].join("."))).toBeNull();
    expect(decryptInviteCode("garbage")).toBeNull();
    vi.stubEnv("JWT_SECRET", "another-secret-xxxxxxx");
    expect(decryptInviteCode(stored)).toBeNull();
  });
});
