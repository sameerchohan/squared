import type { ManualSettlementMode } from "@/db/schema";

// How a group's members can settle up. A group stores two things (see
// groups.manual_settlement_mode and groups.ach_enabled); people choose from
// three options. This translates between the two and holds the rules about
// which combinations make sense.

export type SettlementOption = "payment_app" | "trust" | "ach";

export type GroupSettlementSettings = {
  manualMode: ManualSettlementMode;
  achEnabled: boolean;
};

export type Result<T> = { ok: true; value: T } | { ok: false; reason: string };

type StripeAvailability = { stripeAvailable: boolean };

const OPTIONS: readonly SettlementOption[] = ["payment_app", "trust", "ach"];

/**
 * Turns the options someone picked into settings a group can store, or says
 * why the choice doesn't work.
 *
 * At least one option, at most two. Trust and Payment app can't go together:
 * one has the payer vouch for an off-app payment and the other the payee, and
 * a group needs one answer to who that is. ACH goes with either, because
 * Stripe confirms it rather than a member, but only where Stripe runs.
 */
export function parseSettlementOptions(
  selected: SettlementOption[],
  { stripeAvailable }: StripeAvailability
): Result<GroupSettlementSettings> {
  if (selected.length === 0) {
    return { ok: false, reason: "Pick at least one way to settle up" };
  }
  if (selected.some((option) => !OPTIONS.includes(option))) {
    return { ok: false, reason: "That isn't a way to settle up" };
  }
  if (new Set(selected).size !== selected.length) {
    return { ok: false, reason: "Each option can only be picked once" };
  }
  if (selected.includes("trust") && selected.includes("payment_app")) {
    return { ok: false, reason: "Choose either Trust or Payment app, not both" };
  }
  if (selected.includes("ach") && !stripeAvailable) {
    return { ok: false, reason: "Bank transfers aren't available" };
  }
  // Past the checks above, three options would have to include both manual
  // modes, so two is the most that can reach here.

  const manualMode: ManualSettlementMode = selected.includes("payment_app")
    ? "payment_app"
    : selected.includes("trust")
      ? "trust"
      : "none";
  return { ok: true, value: { manualMode, achEnabled: selected.includes("ach") } };
}

/** The options a group's settings stand for, whatever this deployment offers. */
export function optionsFromSettings(settings: GroupSettlementSettings): SettlementOption[] {
  const options: SettlementOption[] = [];
  if (settings.manualMode !== "none") options.push(settings.manualMode);
  if (settings.achEnabled) options.push("ach");
  return options;
}

/**
 * What members of the group can actually use here. ACH is dropped wherever
 * Stripe is off, even if the group has it switched on: a dev database copied
 * into another environment must not make a bank-transfer button appear.
 */
export function effectiveOptions(
  settings: GroupSettlementSettings,
  { stripeAvailable }: StripeAvailability
): SettlementOption[] {
  return optionsFromSettings(settings).filter((option) => option !== "ach" || stripeAvailable);
}

export function canUse(
  settings: GroupSettlementSettings,
  option: SettlementOption,
  availability: StripeAvailability
): boolean {
  return effectiveOptions(settings, availability).includes(option);
}
