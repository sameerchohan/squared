import { describe, expect, it } from "vitest";
import { safeNext } from "./safe-next";

describe("safeNext", () => {
  it("allows a join link and a group page", () => {
    expect(safeNext("/join/" + "a".repeat(32))).toBe("/join/" + "a".repeat(32));
    expect(safeNext("/groups/6f1c2b9e-4d3a-4f8b-9c1d-2e3f4a5b6c7d")).toBe("/groups/6f1c2b9e-4d3a-4f8b-9c1d-2e3f4a5b6c7d");
  });
  it.each([
    null,
    "",
    "https://evil.example.com",
    "//evil.example.com",
    "/\\evil.example.com",
    "javascript:alert(1)",
    "/join/short",
    "/join/" + "a".repeat(32) + "/../../account",
    "/groups/x?y",
    "/account",
  ])("sends %j back to the dashboard", (value) => {
    expect(safeNext(value)).toBe("/");
  });
});
