import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/db";
import { users } from "@/db/schema";
import { makeUser, resetDb } from "@/test/db";
import { call, session } from "@/test/routes";

vi.mock("@/server/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/auth")>()),
  requireUserId: async () => session.userId,
  getSessionUserId: async () => session.userId,
}));

const { GET, PATCH } = await import("./route");

beforeEach(resetDb);

const save = (as: string, body: Record<string, unknown>) => call(PATCH, { as, method: "PATCH", body });
async function stored(id: string) {
  const [u] = await db
    .select({
      venmoUsername: users.venmoUsername,
      cashappCashtag: users.cashappCashtag,
      phoneE164: users.phoneE164,
      zelleContact: users.zelleContact,
      preferredPaymentApp: users.preferredPaymentApp,
    })
    .from(users)
    .where(eq(users.id, id));
  return u;
}

describe("saving your payment handles", () => {
  it("cleans what people actually type and stores the plain form", async () => {
    const me = await makeUser();
    const res = await save(me.id, {
      venmoUsername: " @Sameer-Chohan ",
      cashappCashtag: "$sameer",
      phoneE164: "(281) 555-0123",
      zelleContact: "Sameer@Example.com",
      preferredPaymentApp: "venmo",
    });
    expect(res.status).toBe(200);
    const expected = {
      venmoUsername: "Sameer-Chohan",
      cashappCashtag: "sameer",
      phoneE164: "+12815550123",
      zelleContact: "sameer@example.com",
      preferredPaymentApp: "venmo",
    };
    expect(res.body.handles).toEqual(expected);
    expect(await stored(me.id)).toEqual(expected);
  });

  it("changes only the fields sent", async () => {
    const me = await makeUser({ venmoUsername: "keepme", cashappCashtag: "old" });
    await save(me.id, { cashappCashtag: "$new" });
    expect(await stored(me.id)).toMatchObject({ venmoUsername: "keepme", cashappCashtag: "new" });
  });

  it("clears a field sent empty", async () => {
    const me = await makeUser({ venmoUsername: "keepme" });
    await save(me.id, { venmoUsername: "" });
    expect((await stored(me.id)).venmoUsername).toBeNull();
  });

  it("refuses a bad value with a message for that field, and saves nothing", async () => {
    const me = await makeUser({ venmoUsername: "keepme" });
    const res = await save(me.id, { venmoUsername: "@ab", cashappCashtag: "$good" });
    expect(res.status).toBe(400);
    expect(String(res.body.error)).toContain("Venmo usernames are 5–30");
    expect(await stored(me.id)).toMatchObject({ venmoUsername: "keepme", cashappCashtag: null });
  });

  it("refuses preferring an app you can't be paid through", async () => {
    const me = await makeUser();
    const res = await save(me.id, { preferredPaymentApp: "cashapp" });
    expect(res).toMatchObject({ status: 400, body: { error: "Add your Cash App details before making it your preferred app." } });
  });

  it("lets a US phone count for Venmo's fallback when preferring Venmo", async () => {
    const me = await makeUser();
    expect((await save(me.id, { phoneE164: "2815550123", preferredPaymentApp: "venmo" })).status).toBe(200);
  });

  it("clears the preference when you remove that app's handle, rather than refusing", async () => {
    const me = await makeUser({ cashappCashtag: "sameer", preferredPaymentApp: "cashapp" });
    const res = await save(me.id, { cashappCashtag: null });
    expect(res.status).toBe(200);
    expect(await stored(me.id)).toMatchObject({ cashappCashtag: null, preferredPaymentApp: null });
  });

  it("refuses fields that aren't handles", async () => {
    const me = await makeUser();
    expect((await save(me.id, { email: "x@y.z" })).status).toBe(400);
    expect((await save(me.id, { stripeAccountId: "acct_x" })).status).toBe(400);
  });

  it("returns only your own handles", async () => {
    const me = await makeUser({ venmoUsername: "mine-only" });
    await makeUser({ venmoUsername: "someone-else" });
    const res = await call(GET, { as: me.id });
    expect(res.body.handles).toMatchObject({ venmoUsername: "mine-only" });
    expect(res.text).not.toContain("someone-else");
  });
});
