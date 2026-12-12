import { beforeEach, describe, expect, it, vi } from "vitest";
import { insertSettlement, makeExpense, makeGroup, makeUser, resetDb } from "@/test/db";

// Payment handles (Venmo, Cash App, phone, Zelle) are shown only to someone
// paying that person, in that moment. No read endpoint that exists today may
// return them, to anyone: not to fellow members, not to the user themselves
// through a list, and never to an outsider. Every GET is called as a member
// and the whole JSON response is searched for each value, so a new field
// that leaks one fails here however it's named.

const session = vi.hoisted(() => ({ userId: "" }));
vi.mock("@/server/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/auth")>()),
  requireUserId: async () => session.userId,
  getSessionUserId: async () => session.userId,
}));

const routes = {
  me: await import("./auth/me/route"),
  groups: await import("./groups/route"),
  group: await import("./groups/[groupId]/route"),
  overview: await import("./groups/[groupId]/overview/route"),
  balances: await import("./groups/[groupId]/balances/route"),
  expenses: await import("./groups/[groupId]/expenses/route"),
  settlements: await import("./groups/[groupId]/settlements/route"),
  guests: await import("./groups/[groupId]/guests/route"),
};
const { loadDashboard, loadGroupOverview } = await import("@/server/group-data");

const HANDLES = {
  venmoUsername: "secret-venmo-handle",
  cashappCashtag: "SecretCashtag",
  phoneE164: "+12815550199",
  zelleContact: "zelle-secret@example.com",
};

beforeEach(resetDb);

async function scenario() {
  const payee = await makeUser({ name: "Payee", ...HANDLES, preferredPaymentApp: "venmo" });
  const payer = await makeUser({ name: "Payer" });
  const outsider = await makeUser({ name: "Outsider" });
  const group = await makeGroup(payee.id, [payer.id]);
  await makeExpense(group.id, payee.id, { [payee.id]: 1000, [payer.id]: 1000 });
  await insertSettlement({
    groupId: group.id,
    fromUser: payer.id,
    toUser: payee.id,
    amountCents: 400,
    method: "payment_app",
    paymentApp: "venmo",
    status: "awaiting_confirmation",
  });
  return { payee, payer, outsider, group };
}

type Handler = (req: Request, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;

async function get(route: { GET?: unknown }, actorId: string, params: Record<string, string> = {}) {
  session.userId = actorId;
  const res = await (route.GET as Handler)(new Request("http://test/"), { params: Promise.resolve(params) });
  return { status: res.status, text: await res.text() };
}

function expectNoHandles(text: string, where: string) {
  for (const [field, value] of Object.entries(HANDLES)) {
    expect(text, `${where} leaked ${field}`).not.toContain(value);
    // The phone number without its plus, in case something reformats it.
    if (field === "phoneE164") expect(text, `${where} leaked the phone digits`).not.toContain(value.slice(1));
  }
  // Field names, camel or snake case. Which app a payment used ("venmo") is
  // history, not a handle, and is allowed.
  for (const field of [
    "venmoUsername",
    "venmo_username",
    "cashappCashtag",
    "cashapp_cashtag",
    "phoneE164",
    "phone_e164",
    "zelleContact",
    "zelle_contact",
    "preferredPaymentApp",
    "preferred_payment_app",
  ]) {
    expect(text, `${where} exposes a ${field} field`).not.toContain(`"${field}"`);
  }
}

describe("payment handles never appear in read endpoints", () => {
  it.each(["payer", "payee"] as const)("as the %s, across every group endpoint", async (who) => {
    const s = await scenario();
    const actor = s[who].id;
    const params = { groupId: s.group.id };
    for (const [name, route] of Object.entries(routes)) {
      const res = await get(route, actor, name === "me" || name === "groups" ? {} : params);
      expect(res.status, `${name} as ${who}`).toBe(200);
      expectNoHandles(res.text, `GET ${name} as ${who}`);
    }
  });

  it("not even the user's own handles, through the dashboard or overview", async () => {
    const s = await scenario();
    expectNoHandles(JSON.stringify(await loadDashboard(s.payee.id)), "dashboard");
    expectNoHandles(JSON.stringify(await loadGroupOverview(s.payee.id, s.group.id)), "overview loader");
  });
});

describe("an outsider learns nothing", () => {
  it("gets 404 from every group endpoint, with no handle in the body", async () => {
    const s = await scenario();
    for (const [name, route] of Object.entries(routes)) {
      if (name === "me" || name === "groups") continue;
      const res = await get(route, s.outsider.id, { groupId: s.group.id });
      expect(res.status, name).toBe(404);
      expectNoHandles(res.text, `GET ${name} as outsider`);
    }
  });

  it("sees none of the group in their own group list", async () => {
    const s = await scenario();
    const res = await get(routes.groups, s.outsider.id);
    expect(JSON.parse(res.text).groups).toEqual([]);
    expectNoHandles(res.text, "group list as outsider");
  });
});
