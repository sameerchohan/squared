import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/db";
import { groups } from "@/db/schema";
import { insertSettlement, makeExpense, makeGroup, makeUser, resetDb } from "@/test/db";
import { call, session } from "@/test/routes";

vi.mock("@/server/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/auth")>()),
  requireUserId: async () => session.userId,
  getSessionUserId: async () => session.userId,
}));

const groupsRoute = await import("./route");
const settingsRoute = await import("./[groupId]/settings/route");
const groupRoute = await import("./[groupId]/route");
const overviewRoute = await import("./[groupId]/overview/route");
const resolveRoute = await import("./[groupId]/settlements/[settlementId]/resolve/route");

beforeEach(resetDb);
afterEach(() => vi.unstubAllEnvs());

const create = (as: string, body: Record<string, unknown>) => call(groupsRoute.POST, { as, body });
const patch = (as: string, groupId: string, body: Record<string, unknown>) =>
  call(settingsRoute.PATCH, { as, method: "PATCH", params: { groupId }, body });

async function stored(groupId: string) {
  const [g] = await db.select().from(groups).where(eq(groups.id, groupId));
  return { manualMode: g.manualSettlementMode, achEnabled: g.achEnabled };
}

describe("creating a group", () => {
  it("defaults to Payment app when no options are sent (an older client)", async () => {
    const me = await makeUser();
    const res = await create(me.id, { name: "Trip" });
    expect(res.status).toBe(201);
    const id = (res.body.group as { id: string }).id;
    expect(await stored(id)).toEqual({ manualMode: "payment_app", achEnabled: false });
  });

  it.each([
    [["trust"], "trust", false],
    [["payment_app"], "payment_app", false],
  ] as const)("stores %j with Stripe off", async (options, manualMode, achEnabled) => {
    const me = await makeUser();
    const res = await create(me.id, { name: "Trip", settlementOptions: options });
    expect(await stored((res.body.group as { id: string }).id)).toEqual({ manualMode, achEnabled });
  });

  it.each([
    [["ach"], "none", true],
    [["payment_app", "ach"], "payment_app", true],
    [["trust", "ach"], "trust", true],
  ] as const)("stores %j with Stripe on", async (options, manualMode, achEnabled) => {
    vi.stubEnv("STRIPE_PAYMENTS_ENABLED", "true");
    const me = await makeUser();
    const res = await create(me.id, { name: "Trip", settlementOptions: options });
    expect(res.status).toBe(201);
    expect(await stored((res.body.group as { id: string }).id)).toEqual({ manualMode, achEnabled });
  });

  it.each([
    [[], "Pick at least one way to settle up"],
    [["trust", "payment_app"], "Choose either Trust or Payment app, not both"],
    [["ach"], "Bank transfers aren't available"],
  ])("refuses %j with the rule's own message", async (options, message) => {
    const me = await makeUser();
    const res = await create(me.id, { name: "Trip", settlementOptions: options });
    expect(res).toMatchObject({ status: 400, body: { error: message } });
    expect(await db.select().from(groups)).toEqual([]);
  });

  it.each([[["venmo"]], [["trust", "trust", "trust", "trust"]], ["trust"]])("refuses malformed options %j", async (options) => {
    const me = await makeUser();
    expect((await create(me.id, { name: "Trip", settlementOptions: options })).status).toBe(400);
  });
});

describe("reading a group's options", () => {
  it("reports the effective options, and drops ACH where Stripe is off", async () => {
    const me = await makeUser();
    const group = await makeGroup(me.id, [], { manualSettlementMode: "payment_app", achEnabled: true });
    const read = async () =>
      ((await call(groupRoute.GET, { as: me.id, params: { groupId: group.id } })).body.group as { settlementOptions: string[] })
        .settlementOptions;
    vi.stubEnv("STRIPE_PAYMENTS_ENABLED", "true");
    expect(await read()).toEqual(["payment_app", "ach"]);
    vi.stubEnv("STRIPE_PAYMENTS_ENABLED", "");
    expect(await read()).toEqual(["payment_app"]);
  });

  it("tells each member which apps others can pay them through, without the handles", async () => {
    const alex = await makeUser({ venmoUsername: "alex-secret", zelleContact: "alex-secret@example.com" });
    const blair = await makeUser({ phoneE164: "+12815550123" });
    const casey = await makeUser({ phoneE164: "+447911123456" });
    const group = await makeGroup(alex.id, [blair.id, casey.id]);
    const res = await call(overviewRoute.GET, { as: blair.id, params: { groupId: group.id } });
    const apps = Object.fromEntries(
      (res.body.members as { id: string; availableApps: unknown }[]).map((m) => [m.id, m.availableApps])
    );
    expect(apps[alex.id]).toEqual({ venmo: true, cashapp: false, zelle: true, venmoRequests: true, preferred: null });
    // A US phone is enough for Venmo's fallback and for Zelle, but not for a
    // Venmo request, which needs a username...
    expect(apps[blair.id]).toEqual({ venmo: true, cashapp: false, zelle: true, venmoRequests: false, preferred: null });
    // ...and a non-US one only for Zelle.
    expect(apps[casey.id]).toEqual({ venmo: false, cashapp: false, zelle: true, venmoRequests: false, preferred: null });
    expect(res.text).not.toContain("alex-secret");
    expect(res.text).not.toContain("2815550123");
  });
});

describe("changing a group's options", () => {
  it("lets the creator change them", async () => {
    const owner = await makeUser();
    const group = await makeGroup(owner.id, [], { manualSettlementMode: "trust" });
    const res = await patch(owner.id, group.id, { settlementOptions: ["payment_app"] });
    expect(res.status).toBe(200);
    expect((res.body.group as { settlementOptions: string[] }).settlementOptions).toEqual(["payment_app"]);
    expect(await stored(group.id)).toEqual({ manualMode: "payment_app", achEnabled: false });
  });

  it("refuses anyone else, with the reason", async () => {
    const owner = await makeUser();
    const member = await makeUser();
    const group = await makeGroup(owner.id, [member.id], { manualSettlementMode: "trust" });
    const res = await patch(member.id, group.id, { settlementOptions: ["payment_app"] });
    expect(res).toMatchObject({
      status: 403,
      body: { error: "Only the group's creator can change how the group settles up." },
    });
    expect(await stored(group.id)).toEqual({ manualMode: "trust", achEnabled: false });
  });

  it("answers an outsider with 404", async () => {
    const owner = await makeUser();
    const outsider = await makeUser();
    const group = await makeGroup(owner.id, []);
    expect((await patch(outsider.id, group.id, { settlementOptions: ["trust"] })).status).toBe(404);
  });

  it("refuses invalid combinations and unknown fields", async () => {
    const owner = await makeUser();
    const group = await makeGroup(owner.id, []);
    expect((await patch(owner.id, group.id, { settlementOptions: [] })).status).toBe(400);
    expect((await patch(owner.id, group.id, { settlementOptions: ["trust", "payment_app"] })).status).toBe(400);
    expect((await patch(owner.id, group.id, { settlementOptions: ["trust"], name: "x" })).status).toBe(400);
    expect((await patch(owner.id, group.id, {})).status).toBe(400);
  });

  it("leaves a payment waiting for confirmation to finish as it started", async () => {
    const alex = await makeUser({ venmoUsername: "alex-r" });
    const blair = await makeUser();
    const group = await makeGroup(alex.id, [blair.id], { manualSettlementMode: "payment_app" });
    await makeExpense(group.id, alex.id, { [alex.id]: 1000, [blair.id]: 1000 });
    const claim = await insertSettlement({
      groupId: group.id,
      fromUser: blair.id,
      toUser: alex.id,
      amountCents: 1000,
      method: "payment_app",
      paymentApp: "venmo",
      status: "awaiting_confirmation",
    });

    // The group moves to Trust. The claim isn't confirmed or dropped by that...
    await patch(alex.id, group.id, { settlementOptions: ["trust"] });
    const { settlements } = await import("@/db/schema");
    const [still] = await db.select().from(settlements).where(eq(settlements.id, claim.id));
    expect(still.status).toBe("awaiting_confirmation");

    // ...and the payee can still confirm it.
    const res = await call(resolveRoute.POST, {
      as: alex.id,
      params: { groupId: group.id, settlementId: claim.id },
      body: { action: "confirm" },
    });
    expect(res.status).toBe(200);
  });
});
