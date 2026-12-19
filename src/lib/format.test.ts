import { describe, expect, it } from "vitest";
import { countMoneyParts, formatCents, parseDollarsToCents, parseMoneySum, centsToDecimal, timeAgo } from "./format";

describe("parseMoneySum", () => {
  it("adds up several amounts typed into one field", () => {
    expect(parseMoneySum("15+2+7")).toBe(2400);
    expect(parseMoneySum("15 2 7")).toBe(2400);
    expect(parseMoneySum("15.50 + 2.25")).toBe(1775);
  });

  it("still takes a single amount", () => {
    expect(parseMoneySum("24")).toBe(2400);
    expect(parseMoneySum("24.50")).toBe(2450);
  });

  it("treats blank as nothing", () => {
    expect(parseMoneySum("")).toBe(0);
    expect(parseMoneySum("   ")).toBe(0);
  });

  it("tolerates what a half-typed sum looks like", () => {
    expect(parseMoneySum("15+")).toBe(1500);
    expect(parseMoneySum("15++2")).toBe(1700);
    expect(parseMoneySum(" 15 + 2 ")).toBe(1700);
  });

  it("does not split on a comma, which belongs inside an amount", () => {
    // "1,234.56" is one number; splitting it would silently read 1 and 234.56.
    expect(parseMoneySum("1,234.56")).toBeNull();
  });

  it("rejects anything that is not an amount", () => {
    expect(parseMoneySum("15+abc")).toBeNull();
    expect(parseMoneySum("$15+2")).toBeNull();
    expect(parseMoneySum("15.999")).toBeNull();
    expect(parseMoneySum("-15")).toBeNull();
  });

  it("never disagrees with the single-amount parser", () => {
    for (const value of ["0", "0.01", "9.99", "1000", "12.30"]) {
      expect(parseMoneySum(value)).toBe(parseDollarsToCents(value));
    }
  });

  it("counts the parts so the form knows when to show its working", () => {
    expect(countMoneyParts("15+2+7")).toBe(3);
    expect(countMoneyParts("24")).toBe(1);
    expect(countMoneyParts("")).toBe(0);
    expect(countMoneyParts("15+")).toBe(1);
  });
});

describe("formatCents", () => {
  it("renders whole and part dollars", () => {
    expect(formatCents(0)).toBe("$0.00");
    expect(formatCents(5)).toBe("$0.05");
    expect(formatCents(2400)).toBe("$24.00");
    expect(formatCents(-2400)).toBe("-$24.00");
  });
});

describe("centsToDecimal", () => {
  it("formats cents as a bare decimal, with no symbol", () => {
    expect(centsToDecimal(1)).toBe("0.01");
    expect(centsToDecimal(10)).toBe("0.10");
    expect(centsToDecimal(100)).toBe("1.00");
    expect(centsToDecimal(1050)).toBe("10.50");
    expect(centsToDecimal(99_999_999)).toBe("999999.99");
  });

  it("never goes through floating point", () => {
    // 0.1 + 0.2 style errors would show up as 0.30000000000000004 or 0.29.
    for (const cents of [29, 30, 57, 115, 1005, 12_345, 99_999_999]) {
      const [dollars, frac] = centsToDecimal(cents).split(".");
      expect(Number(dollars) * 100 + Number(frac)).toBe(cents);
      expect(frac).toHaveLength(2);
    }
  });

  it("refuses negative, fractional and unsafe values", () => {
    expect(() => centsToDecimal(-1)).toThrow(RangeError);
    expect(() => centsToDecimal(1.5)).toThrow(RangeError);
    expect(() => centsToDecimal(Number.MAX_SAFE_INTEGER + 1)).toThrow(RangeError);
    expect(() => centsToDecimal(Number.NaN)).toThrow(RangeError);
  });
});

describe("timeAgo", () => {
  const now = Date.parse("2026-12-18T12:00:00Z");
  const ago = (sec: number) => timeAgo(new Date(now - sec * 1000).toISOString(), now);
  it("rounds down at each unit boundary", () => {
    expect(ago(0)).toBe("just now");
    expect(ago(59)).toBe("just now");
    expect(ago(60)).toBe("1m ago");
    expect(ago(3599)).toBe("59m ago");
    expect(ago(3600)).toBe("1h ago");
    expect(ago(86399)).toBe("23h ago");
    expect(ago(86400)).toBe("1d ago");
    expect(ago(86400 * 7 - 1)).toBe("6d ago");
    expect(ago(86400 * 7)).toBe("1w ago");
  });
  it("treats a future time as just now", () => {
    expect(ago(-500)).toBe("just now");
  });
});
