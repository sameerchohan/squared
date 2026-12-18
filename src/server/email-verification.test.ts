import { SignJWT } from "jose";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkVerifyToken, mintVerifyToken, readVerifySubject } from "./email-verification";

const user = { id: "6f1c2b9e-4d3a-4f8b-9c1d-2e3f4a5b6c7d", email: "maya@example.com" };

beforeEach(() => vi.stubEnv("JWT_SECRET", "test-secret-0123456789"));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe("email verification tokens", () => {
  it("verifies for the user and address it was minted for", async () => {
    const token = await mintVerifyToken(user);
    expect(readVerifySubject(token)).toBe(user.id);
    expect(await checkVerifyToken(token, user)).toBe(true);
  });

  it("matches the address case-insensitively", async () => {
    const token = await mintVerifyToken(user);
    expect(await checkVerifyToken(token, { ...user, email: "Maya@Example.com" })).toBe(true);
  });

  it("fails once the account's email has changed", async () => {
    const token = await mintVerifyToken(user);
    expect(await checkVerifyToken(token, { ...user, email: "new@example.com" })).toBe(false);
  });

  it("fails for a different user, even at the same address", async () => {
    const token = await mintVerifyToken(user);
    expect(await checkVerifyToken(token, { ...user, id: "0e1c2b9e-4d3a-4f8b-9c1d-2e3f4a5b6c7d" })).toBe(false);
  });

  it("fails after 24 hours", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-18T12:00:00Z") });
    const token = await mintVerifyToken(user);
    vi.setSystemTime(new Date("2026-12-19T12:00:01Z"));
    expect(await checkVerifyToken(token, user)).toBe(false);
  });

  it("fails when signed with another secret, or forged without one", async () => {
    const token = await mintVerifyToken(user);
    vi.stubEnv("JWT_SECRET", "a-different-secret-xx");
    expect(await checkVerifyToken(token, user)).toBe(false);
    const forged = await new SignJWT({}).setProtectedHeader({ alg: "HS256" }).setSubject(user.id).setExpirationTime("1h").sign(new Uint8Array(32));
    expect(await checkVerifyToken(forged, user)).toBe(false);
  });

  it("rejects garbage and non-uuid subjects before any lookup", () => {
    expect(readVerifySubject("not-a-token")).toBeNull();
    const fake = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiInOyBkcm9wIHRhYmxlIHVzZXJzOy0tIn0.x";
    expect(readVerifySubject(fake)).toBeNull();
  });
});
