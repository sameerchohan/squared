import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/db";
import { users } from "@/db/schema";
import { consumeVerifyToken, mintVerifyToken } from "@/server/email-verification";
import { makeUser, resetDb } from "@/test/db";
import { call, flushAfterResponse, session } from "@/test/routes";

vi.mock("@/server/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/auth")>()),
  requireUserId: async () => session.userId,
  getSessionUserId: async () => session.userId,
  createSession: async (id: string) => void (session.userId = id),
}));
const mail = vi.hoisted(() => ({ sent: [] as { to: string; link: string; userId: string }[] }));
vi.mock("@/server/mailer", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/mailer")>()),
  sendVerificationEmail: async (p: { to: string; link: string; userId: string }) => void mail.sent.push(p),
}));

const send = await import("./route");
const register = await import("../register/route");

beforeEach(async () => {
  await resetDb();
  mail.sent.length = 0;
  vi.stubEnv("JWT_SECRET", "test-secret-0123456789");
});
afterEach(() => vi.unstubAllEnvs());

const tokenOf = (link: string) => new URL(link).searchParams.get("token")!;
const verifiedAt = async (id: string) => (await db.select({ v: users.emailVerifiedAt }).from(users).where(eq(users.id, id)))[0].v;

describe("verifying an email", () => {
  it("emails a link on sign-up that verifies the new account", async () => {
    const res = await call(register.POST, { as: "", body: { email: "New@Example.com", name: "New", password: "password-123" } });
    expect(res.status).toBe(201);
    await flushAfterResponse();
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0].to).toBe("new@example.com");
    expect(mail.sent[0].link).toMatch(/\/verify-email\?token=/);
    const id = (res.body.user as { id: string }).id;
    expect(await verifiedAt(id)).toBeNull();
    expect(await consumeVerifyToken(tokenOf(mail.sent[0].link))).toBe("verified");
    expect(await verifiedAt(id)).toBeInstanceOf(Date);
  });

  it("is harmless to click twice, and doesn't move the original time", async () => {
    const u = await makeUser();
    const token = await mintVerifyToken(u);
    await consumeVerifyToken(token);
    const first = await verifiedAt(u.id);
    expect(await consumeVerifyToken(token)).toBe("verified");
    expect(await verifiedAt(u.id)).toEqual(first);
  });

  it("refuses a link once the account's email has changed", async () => {
    const u = await makeUser();
    const token = await mintVerifyToken(u);
    await db.update(users).set({ email: "changed@example.com" }).where(eq(users.id, u.id));
    expect(await consumeVerifyToken(token)).toBe("invalid");
    expect(await verifiedAt(u.id)).toBeNull();
  });

  it("refuses garbage, and a token for an account that doesn't exist", async () => {
    expect(await consumeVerifyToken("garbage")).toBe("invalid");
    expect(await consumeVerifyToken(await mintVerifyToken({ id: "6f1c2b9e-4d3a-4f8b-9c1d-2e3f4a5b6c7d", email: "x@y.z" }))).toBe("invalid");
  });

  it("resends on request, at most three times in fifteen minutes", async () => {
    const u = await makeUser();
    for (let i = 0; i < 3; i++) expect((await call(send.POST, { as: u.id, body: {} })).body).toEqual({ ok: true, alreadyVerified: false });
    expect((await call(send.POST, { as: u.id, body: {} })).status).toBe(429);
    await flushAfterResponse();
    expect(mail.sent).toHaveLength(3);
    expect(new Set(mail.sent.map((m) => m.to))).toEqual(new Set([u.email]));
  });

  it("sends nothing to an account that's already verified", async () => {
    const u = await makeUser({ emailVerifiedAt: new Date() });
    expect((await call(send.POST, { as: u.id, body: {} })).body).toEqual({ ok: true, alreadyVerified: true });
    await flushAfterResponse();
    expect(mail.sent).toEqual([]);
  });
});
