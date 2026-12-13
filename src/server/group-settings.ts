import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { db, type DbTransaction } from "@/db";
import { groups, users, type ManualSettlementMode, type SettlementMethod } from "@/db/schema";
import { parseSettlementOptions, type GroupSettlementSettings, type SettlementOption } from "@/lib/settlement-modes";
import { ApiError } from "./errors";
import { stripePaymentsEnabled } from "./features";

export const settlementOptionsSchema = z
  .array(z.enum(["payment_app", "trust", "ach"]))
  .max(3);

/** The options a request asked for, as settings to store, or a 400 saying why not. */
export function settingsFromRequest(selected: SettlementOption[]): GroupSettlementSettings {
  const parsed = parseSettlementOptions(selected, { stripeAvailable: stripePaymentsEnabled() });
  if (!parsed.ok) throw new ApiError(400, parsed.reason);
  return parsed.value;
}

/** Which option a settlement method belongs to. */
export const OPTION_FOR_METHOD: Record<SettlementMethod, SettlementOption> = {
  stripe: "ach",
  cash: "trust",
  payment_app: "payment_app",
};

export const OPTION_LABEL: Record<SettlementOption, string> = {
  payment_app: "payment apps",
  trust: "Trust",
  ach: "bank transfers",
};

export async function loadGroupSettings(executor: typeof db | DbTransaction, groupId: string) {
  const [row] = await executor
    .select({
      id: groups.id,
      name: groups.name,
      createdBy: groups.createdBy,
      ownerName: users.name,
      manualMode: groups.manualSettlementMode,
      achEnabled: groups.achEnabled,
      archivedAt: groups.archivedAt,
    })
    .from(groups)
    .innerJoin(users, eq(users.id, groups.createdBy))
    .where(and(eq(groups.id, groupId), isNull(groups.deletedAt)))
    .limit(1);
  if (!row) throw new ApiError(404, "Group not found");
  return {
    ...row,
    settings: { manualMode: row.manualMode as ManualSettlementMode, achEnabled: row.achEnabled },
  };
}
