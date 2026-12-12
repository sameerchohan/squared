import { describe, expect, it } from "vitest";
import { hasHandleFor, normalizePhone, paymentHandlesSchema } from "./payment-handles";

const parse = (input: unknown) => paymentHandlesSchema.safeParse(input);
const value = (input: unknown) => {
  const result = parse(input);
  if (!result.success) throw new Error(result.error.issues[0].message);
  return result.data;
};
const error = (input: unknown) => {
  const result = parse(input);
  return result.success ? null : { path: result.error.issues[0].path.join("."), message: result.error.issues[0].message };
};

describe("Venmo username", () => {
  it.each([
    ["@Sameer-Chohan", "Sameer-Chohan"],
    ["Sameer-Chohan", "Sameer-Chohan"],
    ["  @sameer_c  ", "sameer_c"],
    ["abcde", "abcde"],
  ])("cleans %j to %j", (input, cleaned) => {
    expect(value({ venmoUsername: input }).venmoUsername).toBe(cleaned);
  });

  it.each(["", "   ", "@", null])("treats %j as no username", (input) => {
    expect(value({ venmoUsername: input }).venmoUsername).toBeNull();
  });

  it.each(["abcd", "a".repeat(31), "sameer chohan", "sam.eer", "@@sameer", "venmo.com/sameer"])(
    "refuses %j with a message that says what's allowed",
    (input) => {
      expect(error({ venmoUsername: input })).toEqual({
        path: "venmoUsername",
        message: "Venmo usernames are 5–30 letters, numbers, hyphens or underscores.",
      });
    }
  );
});

describe("Cash App cashtag", () => {
  it.each([
    ["$sameer", "sameer"],
    ["sameer", "sameer"],
    [" $Sameer_1 ", "Sameer_1"],
  ])("cleans %j to %j", (input, cleaned) => {
    expect(value({ cashappCashtag: input }).cashappCashtag).toBe(cleaned);
  });

  it.each(["1sameer", "sam-eer", "a".repeat(21), "$$sameer", "$ sameer"])("refuses %j", (input) => {
    expect(error({ cashappCashtag: input })?.path).toBe("cashappCashtag");
  });

  it("treats an empty value as none", () => {
    expect(value({ cashappCashtag: "$" }).cashappCashtag).toBeNull();
  });
});

describe("phone", () => {
  it.each([
    ["(281) 555-0123", "+12815550123"],
    ["281-555-0123", "+12815550123"],
    ["281.555.0123", "+12815550123"],
    ["2815550123", "+12815550123"],
    ["1 281 555 0123", "+12815550123"],
    ["+1 (281) 555-0123", "+12815550123"],
    ["+44 7911 123456", "+447911123456"],
    ["  +12815550123 ", "+12815550123"],
  ])("normalizes %j to %j", (input, e164) => {
    expect(normalizePhone(input)).toBe(e164);
    expect(value({ phoneE164: input }).phoneE164).toBe(e164);
  });

  it.each(["555-0123", "12345678901234567", "2 81 55", "+0 281 555 0123", "phone", "281-555-O123"])(
    "refuses %j",
    (input) => {
      expect(normalizePhone(input)).toBeNull();
      expect(error({ phoneE164: input })?.path).toBe("phoneE164");
    }
  );

  it("treats blank as none", () => {
    expect(value({ phoneE164: "  " }).phoneE164).toBeNull();
  });
});

describe("Zelle contact", () => {
  it("keeps an email, trimmed and lowercased", () => {
    expect(value({ zelleContact: "  Sameer@Example.com " }).zelleContact).toBe("sameer@example.com");
  });

  it("normalizes a phone number", () => {
    expect(value({ zelleContact: "(281) 555-0123" }).zelleContact).toBe("+12815550123");
  });

  it.each(["sameer@", "@example.com", "sameer example.com", "12", "not a contact"])("refuses %j", (input) => {
    expect(error({ zelleContact: input })).toEqual({
      path: "zelleContact",
      message: "Enter the email or US phone number you use with Zelle.",
    });
  });

  it("refuses an email longer than an email can be", () => {
    expect(error({ zelleContact: `${"a".repeat(250)}@b.co` })?.path).toBe("zelleContact");
  });
});

describe("preferred app", () => {
  it.each(["venmo", "cashapp", "zelle", null])("accepts %j", (app) => {
    expect(value({ preferredPaymentApp: app }).preferredPaymentApp).toBe(app);
  });

  it("refuses an app Squared doesn't hand off to", () => {
    expect(error({ preferredPaymentApp: "paypal" })?.path).toBe("preferredPaymentApp");
  });
});

describe("the schema as a whole", () => {
  it("leaves out fields that weren't sent, so a partial update changes only those", () => {
    expect(value({ venmoUsername: "@abcdef" })).toEqual({ venmoUsername: "abcdef" });
    expect(value({})).toEqual({});
  });

  it("refuses fields it doesn't know, rather than silently dropping them", () => {
    expect(parse({ venmo: "abcdef" }).success).toBe(false);
    expect(parse({ email: "x@y.z" }).success).toBe(false);
  });

  it("refuses non-string values", () => {
    expect(parse({ venmoUsername: 12345 }).success).toBe(false);
    expect(parse({ phoneE164: ["+12815550123"] }).success).toBe(false);
  });

  it("produces values the database's own checks accept", () => {
    // The same patterns as users_*_check in schema.ts.
    const v = value({
      venmoUsername: "@Sameer-Chohan",
      cashappCashtag: "$sameer",
      phoneE164: "(281) 555-0123",
      zelleContact: "Me@Example.com",
    });
    expect(v.venmoUsername).toMatch(/^[A-Za-z0-9_-]{5,30}$/);
    expect(v.cashappCashtag).toMatch(/^[A-Za-z][A-Za-z0-9_]{0,19}$/);
    expect(v.phoneE164).toMatch(/^[+][1-9][0-9]{7,14}$/);
    expect(v.zelleContact!.length).toBeGreaterThanOrEqual(3);
  });
});

describe("hasHandleFor", () => {
  const none = { venmoUsername: null, cashappCashtag: null, phoneE164: null, zelleContact: null };

  it("knows Venmo from a username, or a US phone for the fallback", () => {
    expect(hasHandleFor({ ...none, venmoUsername: "abcdef" }, "venmo")).toBe(true);
    expect(hasHandleFor({ ...none, phoneE164: "+12815550123" }, "venmo")).toBe(true);
    expect(hasHandleFor({ ...none, phoneE164: "+447911123456" }, "venmo")).toBe(false);
  });

  it("knows Cash App only from a cashtag", () => {
    expect(hasHandleFor({ ...none, cashappCashtag: "sameer" }, "cashapp")).toBe(true);
    expect(hasHandleFor({ ...none, phoneE164: "+12815550123" }, "cashapp")).toBe(false);
  });

  it("knows Zelle from a contact or any phone", () => {
    expect(hasHandleFor({ ...none, zelleContact: "a@b.co" }, "zelle")).toBe(true);
    expect(hasHandleFor({ ...none, phoneE164: "+447911123456" }, "zelle")).toBe(true);
    expect(hasHandleFor(none, "zelle")).toBe(false);
  });
});
