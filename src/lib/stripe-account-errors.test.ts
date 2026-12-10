import { describe, expect, it } from "vitest";
import { isUnreachableAccountError } from "./stripe-account-errors";

describe("isUnreachableAccountError", () => {
  it("recognises an account owned by a different platform", () => {
    expect(
      isUnreachableAccountError({
        type: "StripePermissionError",
        code: "account_invalid",
        message:
          "The provided key 'sk_test_***' does not have access to account 'acct_123' (or that account does not exist).",
      })
    ).toBe(true);
  });

  it("recognises a deleted account reported as a missing resource", () => {
    expect(
      isUnreachableAccountError({
        type: "StripeInvalidRequestError",
        code: "resource_missing",
        param: "account",
        message: "No such account: 'acct_123'",
      })
    ).toBe(true);
    expect(
      isUnreachableAccountError({
        code: "resource_missing",
        message: "No such account: 'acct_123'",
      })
    ).toBe(true);
  });

  it("ignores missing resources that are not the account", () => {
    expect(
      isUnreachableAccountError({
        code: "resource_missing",
        param: "price",
        message: "No such price: 'price_123'",
      })
    ).toBe(false);
  });

  it("never treats transient or configuration failures as a dead account", () => {
    for (const error of [
      { type: "StripeConnectionError", message: "socket hang up" },
      { type: "StripeRateLimitError", code: "rate_limit" },
      { type: "StripeAuthenticationError", message: "Invalid API Key provided" },
      new Error("boom"),
      null,
      undefined,
      "account_invalid",
    ]) {
      expect(isUnreachableAccountError(error)).toBe(false);
    }
  });
});
