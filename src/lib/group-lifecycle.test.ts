import { describe, expect, it } from "vitest";
import { canCloseGroup } from "./group-lifecycle";

const nameOf = (id: string) => ({ a: "Alex", b: "Blair", c: "Casey" })[id] ?? "Someone";
const base = { actorId: "a", createdBy: "a", net: new Map<string, number>(), inFlight: 0, nameOf };

describe("canCloseGroup", () => {
  it("lets the creator close a settled group", () => {
    expect(canCloseGroup(base)).toEqual({ ok: true });
    expect(canCloseGroup({ ...base, net: new Map([["a", 0], ["b", 0]]) })).toEqual({ ok: true });
  });

  it("refuses anyone but the creator, before anything else", () => {
    expect(canCloseGroup({ ...base, actorId: "b", inFlight: 2, net: new Map([["b", -100]]) })).toEqual({
      ok: false,
      status: 403,
      reason: "Only the group's creator can archive or delete it.",
    });
  });

  it("refuses while a payment is in progress", () => {
    expect(canCloseGroup({ ...base, inFlight: 1 })).toEqual({
      ok: false,
      status: 409,
      reason: "A payment is still in progress. Once it's confirmed or canceled, try again.",
    });
  });

  it("names who isn't settled, and how much", () => {
    expect(canCloseGroup({ ...base, net: new Map([["a", 400], ["b", -400]]) })).toEqual({
      ok: false,
      status: 409,
      reason: "Everyone has to be settled up first. Blair still owes $4.00.",
    });
  });

  it("says 'you' for the creator's own debt", () => {
    expect(canCloseGroup({ ...base, net: new Map([["a", -250], ["c", 250]]) }).ok).toBe(false);
    const r = canCloseGroup({ ...base, net: new Map([["a", -250], ["c", 250]]) });
    expect(r.ok === false && r.reason).toBe("Everyone has to be settled up first. You still owe $2.50.");
  });

  it("counts the whole debt when several owe", () => {
    const r = canCloseGroup({ ...base, net: new Map([["a", 500], ["b", -300], ["c", -200]]) });
    expect(r.ok === false && r.reason).toBe("Everyone has to be settled up first. Blair still owes $3.00, and 1 other.");
  });
});
