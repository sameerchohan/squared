import { describe, expect, it } from "vitest";
import {
  buildHandoffOptions,
  buildPaymentNote,
  buildVenmoRequestLink,
  type RecipientHandles,
} from "./payment-links";

const NONE: RecipientHandles = {
  venmoUsername: null,
  cashappCashtag: null,
  phoneE164: null,
  zelleContact: null,
  preferredPaymentApp: null,
};

const ALL: RecipientHandles = {
  venmoUsername: "Sameer-Chohan",
  cashappCashtag: "sameer",
  phoneE164: "+12815550123",
  zelleContact: "sameer@example.com",
  preferredPaymentApp: null,
};

const build = (recipient: Partial<RecipientHandles>, amountCents = 1250, groupName = "Austin Trip") =>
  buildHandoffOptions({ recipient: { ...NONE, ...recipient }, amountCents, groupName });

/** The query parameters of a link, decoded. */
function params(url: string) {
  return Object.fromEntries(new URL(url).searchParams);
}

describe("buildPaymentNote", () => {
  it("names the app and the group", () => {
    expect(buildPaymentNote("Austin Trip")).toBe("Squared · Austin Trip");
  });

  it("keeps the whole note to 140 characters", () => {
    const note = buildPaymentNote("x".repeat(500));
    expect([...note]).toHaveLength(140);
    expect(note.startsWith("Squared · ")).toBe(true);
  });

  it("counts an emoji as one character and never splits one", () => {
    // 10 for "Squared · ", then emoji. Cutting by UTF-16 units would leave a
    // lone surrogate, which Venmo shows as a broken glyph.
    const note = buildPaymentNote("🌮".repeat(200));
    expect([...note]).toHaveLength(140);
    expect(note).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
    expect(note.endsWith("🌮")).toBe(true);
  });

  it("removes control characters and folds whitespace", () => {
    expect(buildPaymentNote("Lake\nhouse\t\u0000 2026\u007F")).toBe("Squared · Lake house 2026");
    expect(buildPaymentNote("  spaced   out  ")).toBe("Squared · spaced out");
  });

  it("falls back to just the app name for a blank group name", () => {
    expect(buildPaymentNote("\n\t ")).toBe("Squared");
  });
});

describe("buildHandoffOptions: Venmo", () => {
  it("builds the universal username link with amount and note", () => {
    const [venmo] = build({ venmoUsername: "Sameer-Chohan" });
    expect(venmo).toEqual({
      app: "venmo",
      kind: "link",
      url: "https://venmo.com/Sameer-Chohan?txn=pay&amount=12.50&note=Squared%20%C2%B7%20Austin%20Trip",
      bestEffort: false,
      mobileOnly: false,
    });
  });

  it.each([
    [1, "0.01"],
    [1050, "10.50"],
    [99_999_999, "999999.99"],
  ])("formats %i cents as %s", (cents, dollars) => {
    const [venmo] = build({ venmoUsername: "abcdef" }, cents);
    expect(venmo.kind === "link" && params(venmo.url).amount).toBe(dollars);
  });

  it("encodes characters that would otherwise break the query string", () => {
    const [venmo] = build({ venmoUsername: "abcdef" }, 500, `Tom & Jerry's #1 "trip" 🎉`);
    if (venmo.kind !== "link") throw new Error("expected a link");
    // The raw URL holds none of them unencoded...
    const query = venmo.url.slice(venmo.url.indexOf("?") + 1);
    expect(query.split("&")).toHaveLength(3);
    expect(venmo.url).not.toContain("#");
    expect(venmo.url).not.toContain('"');
    // ...and the note decodes back to exactly what was meant.
    expect(params(venmo.url)).toEqual({
      txn: "pay",
      amount: "5.00",
      note: `Squared · Tom & Jerry's #1 "trip" 🎉`,
    });
  });

  it("strips a leading @ the user typed, though it should already be gone", () => {
    const [venmo] = build({ venmoUsername: "@Sameer-Chohan" });
    expect(venmo.kind === "link" && venmo.url.startsWith("https://venmo.com/Sameer-Chohan?")).toBe(true);
  });

  it("falls back to the phone number, best effort and phone only", () => {
    const [venmo] = build({ phoneE164: "+12815550123" });
    expect(venmo).toMatchObject({ app: "venmo", kind: "link", bestEffort: true, mobileOnly: true });
    if (venmo.kind !== "link") throw new Error("expected a link");
    expect(venmo.url.startsWith("venmo://paycharge?")).toBe(true);
    expect(params(venmo.url.replace("venmo://", "https://x/"))).toEqual({
      txn: "pay",
      recipients: "2815550123",
      amount: "12.50",
      note: "Squared · Austin Trip",
    });
  });

  it("prefers the username to the phone when both exist", () => {
    const venmos = build({ venmoUsername: "abcdef", phoneE164: "+12815550123" }).filter((o) => o.app === "venmo");
    expect(venmos).toHaveLength(1);
    expect(venmos[0]).toMatchObject({ bestEffort: false, mobileOnly: false });
  });

  it("offers no phone fallback for a number outside the US", () => {
    // Venmo is US-only, and its recipients field takes ten digits.
    expect(build({ phoneE164: "+447911123456" }).filter((o) => o.app === "venmo")).toEqual([]);
  });
});

describe("buildHandoffOptions: Cash App", () => {
  it("builds the cashtag link with the amount, and says it can't carry a note", () => {
    const [cash] = build({ cashappCashtag: "sameer" });
    expect(cash).toEqual({
      app: "cashapp",
      kind: "link",
      url: "https://cash.app/$sameer/12.50",
      noteSupported: false,
    });
  });

  it("strips a leading $ the user typed", () => {
    const [cash] = build({ cashappCashtag: "$sameer" });
    expect(cash.kind === "link" && cash.url).toBe("https://cash.app/$sameer/12.50");
  });
});

describe("buildHandoffOptions: Zelle", () => {
  it("gives the contact and amount to copy, since Zelle has no link", () => {
    const [zelle] = build({ zelleContact: "sameer@example.com" });
    expect(zelle).toEqual({ app: "zelle", kind: "copy", contact: "sameer@example.com", amountText: "12.50" });
  });

  it("falls back to the phone number", () => {
    const [zelle] = build({ phoneE164: "+447911123456" }).filter((o) => o.app === "zelle");
    expect(zelle).toEqual({ app: "zelle", kind: "copy", contact: "+447911123456", amountText: "12.50" });
  });

  it("prefers the Zelle contact to the phone number", () => {
    const [zelle] = build({ zelleContact: "z@example.com", phoneE164: "+12815550123" }).filter((o) => o.app === "zelle");
    expect(zelle.kind === "copy" && zelle.contact).toBe("z@example.com");
  });
});

describe("buildHandoffOptions: which apps, in what order", () => {
  it("offers nothing when the recipient has no handles", () => {
    expect(build({})).toEqual([]);
  });

  it("lists Venmo, Cash App, Zelle by default", () => {
    expect(build(ALL).map((o) => o.app)).toEqual(["venmo", "cashapp", "zelle"]);
  });

  it.each([
    ["venmo", ["venmo", "cashapp", "zelle"]],
    ["cashapp", ["cashapp", "venmo", "zelle"]],
    ["zelle", ["zelle", "venmo", "cashapp"]],
  ] as const)("puts the preferred app, %s, first", (preferred, order) => {
    expect(build({ ...ALL, preferredPaymentApp: preferred }).map((o) => o.app)).toEqual(order);
  });

  it("ignores a preference for an app the recipient hasn't set up", () => {
    expect(build({ cashappCashtag: "sameer", preferredPaymentApp: "venmo" }).map((o) => o.app)).toEqual(["cashapp"]);
  });

  it("leaves out apps without a handle", () => {
    expect(build({ venmoUsername: "abcdef", zelleContact: "a@b.co" }).map((o) => o.app)).toEqual(["venmo", "zelle"]);
  });

  it("treats blank handles as missing", () => {
    expect(build({ venmoUsername: "", cashappCashtag: "  ", zelleContact: "" })).toEqual([]);
  });
});

describe("buildHandoffOptions: amounts", () => {
  it.each([0, -100, 1.5, 100_000_000, Number.NaN])("refuses %s cents", (cents) => {
    expect(() => build(ALL, cents)).toThrow(RangeError);
  });
});

describe("buildVenmoRequestLink", () => {
  it("builds a charge request to the payer's username", () => {
    const url = buildVenmoRequestLink({ payerVenmoUsername: "alex-r", amountCents: 4000, groupName: "Austin Trip" });
    expect(url).toBe("https://venmo.com/alex-r?txn=charge&amount=40.00&note=Squared%20%C2%B7%20Austin%20Trip");
  });

  it("isn't offered without a username: a phone-only request isn't supported", () => {
    expect(buildVenmoRequestLink({ payerVenmoUsername: null, amountCents: 4000, groupName: "x" })).toBeNull();
    expect(buildVenmoRequestLink({ payerVenmoUsername: " ", amountCents: 4000, groupName: "x" })).toBeNull();
  });

  it("strips a stray @ and refuses bad amounts", () => {
    expect(buildVenmoRequestLink({ payerVenmoUsername: "@alex-r", amountCents: 1, groupName: "x" })).toContain(
      "venmo.com/alex-r?txn=charge&amount=0.01"
    );
    expect(() => buildVenmoRequestLink({ payerVenmoUsername: "alex-r", amountCents: 0, groupName: "x" })).toThrow(
      RangeError
    );
  });
});
