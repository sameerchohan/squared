import { describe, expect, it } from "vitest";
import { ApiError, apiHandler, isMalformedValue, isUniqueViolation, pgErrorCode } from "./errors";

// The shape drizzle-orm actually throws: its own error, the driver's inside.
function drizzleWrapped(code: string) {
  const driver = Object.assign(new Error("duplicate key value"), { code });
  return Object.assign(new Error("Failed query: insert into ..."), { cause: driver });
}

describe("pgErrorCode", () => {
  it("reads the code from a bare driver error", () => {
    expect(pgErrorCode({ code: "23505" })).toBe("23505");
  });

  it("reads the code through drizzle's wrapper", () => {
    expect(pgErrorCode(drizzleWrapped("23505"))).toBe("23505");
  });

  it("ignores codes that are not SQLSTATEs", () => {
    expect(pgErrorCode({ code: "ECONNREFUSED" })).toBeUndefined();
    expect(pgErrorCode({ code: "account_invalid" })).toBeUndefined();
    expect(pgErrorCode(null)).toBeUndefined();
    expect(pgErrorCode("23505")).toBeUndefined();
  });
});

describe("isUniqueViolation", () => {
  it("matches a wrapped unique violation (a duplicate registration)", () => {
    expect(isUniqueViolation(drizzleWrapped("23505"))).toBe(true);
  });
  it("does not match other errors", () => {
    expect(isUniqueViolation(drizzleWrapped("23503"))).toBe(false);
    expect(isUniqueViolation(new Error("boom"))).toBe(false);
  });
});

describe("apiHandler", () => {
  it("answers a malformed id with 404, not 500", async () => {
    expect(isMalformedValue(drizzleWrapped("22P02"))).toBe(true);
    const handler = apiHandler(async () => {
      throw drizzleWrapped("22P02");
    });
    const res = await handler(new Request("http://x"), {});
    expect(res.status).toBe(404);
  });
});

describe("ApiError details", () => {
  it("sends details beside the message", async () => {
    const handler = apiHandler(async () => {
      throw new ApiError(409, "Already open", { settlementId: "abc" });
    });
    const res = await handler(new Request("http://test/"), {});
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "Already open", settlementId: "abc" });
  });

  it("never lets details overwrite the message", async () => {
    const handler = apiHandler(async () => {
      throw new ApiError(400, "Real reason", { error: "spoofed" });
    });
    expect(await (await handler(new Request("http://test/"), {})).json()).toEqual({ error: "Real reason" });
  });

  it("sends only the message when there are no details", async () => {
    const handler = apiHandler(async () => {
      throw new ApiError(403, "No");
    });
    expect(await (await handler(new Request("http://test/"), {})).json()).toEqual({ error: "No" });
  });
});
