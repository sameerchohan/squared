import { formatCents } from "./format";

export type CloseCheck = { ok: true } | { ok: false; status: 403 | 409; reason: string };

/**
 * Whether a group can be archived or deleted. Both take it out of everyone's
 * active list, so both are the creator's call, and both wait until nobody
 * owes anything and no payment is still in flight: closing a group must
 * never be a way to make a debt disappear from view.
 */
export function canCloseGroup(input: {
  actorId: string;
  createdBy: string;
  net: Map<string, number>;
  inFlight: number;
  nameOf: (id: string) => string;
}): CloseCheck {
  if (input.actorId !== input.createdBy) {
    return { ok: false, status: 403, reason: "Only the group's creator can archive or delete it." };
  }
  if (input.inFlight > 0) {
    return {
      ok: false,
      status: 409,
      reason: "A payment is still in progress. Once it's confirmed or canceled, try again.",
    };
  }
  const debtors = [...input.net].filter(([, cents]) => cents < 0).sort((x, y) => x[1] - y[1]);
  if (debtors.length > 0) {
    const [id, cents] = debtors[0];
    const who = id === input.actorId ? "You still owe" : `${input.nameOf(id)} still owes`;
    const more = debtors.length > 1 ? `, and ${debtors.length - 1} other${debtors.length > 2 ? "s" : ""}` : "";
    return {
      ok: false,
      status: 409,
      reason: `Everyone has to be settled up first. ${who} ${formatCents(-cents)}${more}.`,
    };
  }
  return { ok: true };
}
