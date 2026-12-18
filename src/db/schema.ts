import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

// All money values are integer cents (USD only for now). Floats never touch
// monetary math anywhere in the codebase.

export const SPLIT_TYPES = ["equal", "exact", "percentage"] as const;
export type SplitType = (typeof SPLIT_TYPES)[number];

export const ONBOARDING_STATUSES = [
  "not_started",
  "pending",
  "active",
  "restricted",
] as const;
export type OnboardingStatus = (typeof ONBOARDING_STATUSES)[number];

export const SETTLEMENT_STATUSES = [
  "pending",
  "processing",
  "succeeded",
  "failed",
  // A payment-app settlement the payer says is sent and the payee hasn't
  // confirmed. It holds the debt, like a pending Stripe payment does.
  "awaiting_confirmation",
  // The payee said the money never arrived.
  "declined",
  // The payer withdrew it before the payee confirmed.
  "canceled",
  // An ACH payment that succeeded and was later returned or disputed.
  "reversed",
] as const;
export type SettlementStatus = (typeof SETTLEMENT_STATUSES)[number];

// How the money actually moved, and so who vouches for it:
//  - "stripe": created pending, and only a webhook moves it on. Card for old
//    settlements, ACH bank transfer from now on, dev only.
//  - "cash": the group's Trust mode. A payment Squared can't observe, recorded
//    already succeeded on the payer's word. The stored name predates the
//    mode's name and stays, because renaming it would rewrite history and
//    break the old code while a deploy rolls out.
//  - "payment_app": handed off to Venmo, Cash App or Zelle. The payer says
//    it's sent; it only counts as paid once the payee confirms.
export const SETTLEMENT_METHODS = ["stripe", "cash", "payment_app"] as const;
export type SettlementMethod = (typeof SETTLEMENT_METHODS)[number];

export const PAYMENT_APPS = ["venmo", "cashapp", "zelle"] as const;
export type PaymentApp = (typeof PAYMENT_APPS)[number];

// How members of a group record a payment that happens outside Squared.
// Trust and payment_app differ only in who vouches for it (the payer or the
// payee), so a group picks one or neither, never both. ACH is a separate
// switch because it can sit alongside either.
export const MANUAL_SETTLEMENT_MODES = ["none", "trust", "payment_app"] as const;
export type ManualSettlementMode = (typeof MANUAL_SETTLEMENT_MODES)[number];

export const users = pgTable(
  "users",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    email: text("email").notNull().unique(),
    passwordHash: text("password_hash").notNull(),
    name: text("name").notNull(),
    // Set once, when the person clicks the link emailed to this address.
    // Null for every account that existed before verification did, and for
    // new ones until they confirm.
    emailVerifiedAt: timestamp("email_verified_at", { withTimezone: true }),
    stripeAccountId: text("stripe_account_id").unique(),
    stripeOnboardingStatus: text("stripe_onboarding_status")
      .notNull()
      .default("not_started"),
    // How this person gets paid through a payment app. All optional, all
    // stored without the "@" or "$" a user might type. They are shown only
    // to members of a group this user is in, and only while paying them
    // (DECISIONS.md: handles are visible only in context).
    venmoUsername: text("venmo_username"),
    cashappCashtag: text("cashapp_cashtag"),
    // Venmo's phone fallback, and a Zelle contact when no other is given.
    phoneE164: text("phone_e164"),
    // Whatever the user registered with Zelle: an email or a phone number.
    // Never filled from the account email automatically.
    zelleContact: text("zelle_contact"),
    preferredPaymentApp: text("preferred_payment_app"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    check(
      "users_onboarding_status_check",
      sql`${t.stripeOnboardingStatus} IN ('not_started', 'pending', 'active', 'restricted')`
    ),
    // The same formats the API validates, so a value that slipped past it
    // (or was written by hand) can't produce a broken payment link.
    check(
      "users_venmo_username_check",
      sql`${t.venmoUsername} IS NULL OR ${t.venmoUsername} ~ '^[A-Za-z0-9_-]{5,30}$'`
    ),
    check(
      "users_cashapp_cashtag_check",
      sql`${t.cashappCashtag} IS NULL OR ${t.cashappCashtag} ~ '^[A-Za-z][A-Za-z0-9_]{0,19}$'`
    ),
    check(
      "users_phone_e164_check",
      sql`${t.phoneE164} IS NULL OR ${t.phoneE164} ~ '^[+][1-9][0-9]{7,14}$'`
    ),
    check(
      "users_zelle_contact_check",
      sql`${t.zelleContact} IS NULL OR char_length(${t.zelleContact}) BETWEEN 3 AND 254`
    ),
    check(
      "users_preferred_payment_app_check",
      sql`${t.preferredPaymentApp} IS NULL OR ${t.preferredPaymentApp} IN ('venmo', 'cashapp', 'zelle')`
    ),
  ]
);

export const groups = pgTable(
  "groups",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    name: text("name").notNull(),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    // Two columns rather than an array of options, so the combinations that
    // make no sense (Trust and Payment app together, or nothing at all) can't
    // be stored. The defaults make every group that existed before this
    // Trust-only, which is what those groups could already do without
    // Stripe. New groups get Payment app from the create form, not from here.
    manualSettlementMode: text("manual_settlement_mode").notNull().default("trust"),
    achEnabled: boolean("ach_enabled").notNull().default(false),
    // Archived: kept for reference under its own tab, read-only, restorable
    // by its creator. Deleted: gone for every member. Both need everyone
    // settled up first. Deleting is soft, because settlements are money
    // records and never cascade (see settlements.group_id).
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    check(
      "groups_manual_settlement_mode_check",
      sql`${t.manualSettlementMode} IN ('none', 'trust', 'payment_app')`
    ),
    check(
      "groups_has_settlement_option_check",
      sql`${t.manualSettlementMode} <> 'none' OR ${t.achEnabled}`
    ),
  ]
);

export const groupMembers = pgTable(
  "group_members",
  {
    groupId: uuid("group_id")
      .notNull()
      .references(() => groups.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    joinedAt: timestamp("joined_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.groupId, t.userId] }),
    index("group_members_user_id_idx").on(t.userId),
  ]
);

/**
 * How an itemised expense was filled in: what each person had to themselves,
 * what the group shared and who was in on each of it, and the charges on top.
 *
 * Held as a document rather than in tables of its own. It is only ever read
 * and written whole, alongside its expense, and never queried across expenses,
 * so rows would buy nothing; and a participant here can be a member or a
 * guest, which relationally would mean a pair of nullable keys and a
 * constraint to keep exactly one of them filled.
 *
 * It is a record of the working, not the ledger. What anybody actually owes
 * lives in expense_shares, with real foreign keys, and is recomputed from this
 * on the server rather than taken from whatever the browser worked out.
 */
export type StoredItemization = {
  version: 1;
  /**
   * Keyed by user id or guest id. `entry` keeps the amounts as they were
   * actually typed when somebody entered several at once ("15+2+7"), so
   * correcting one of them later does not mean working the sum out again.
   */
  individual: {
    participantId: string;
    amountCents: number;
    entry?: string | null;
  }[];
  items: { label: string | null; amountCents: number; sharedBy: string[] }[];
  taxCents: number;
  tipCents: number;
  discountCents: number;
};

export const expenses = pgTable(
  "expenses",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    groupId: uuid("group_id")
      .notNull()
      .references(() => groups.id, { onDelete: "cascade" }),
    paidBy: uuid("paid_by")
      .notNull()
      .references(() => users.id),
    description: text("description").notNull(),
    amountCents: integer("amount_cents").notNull(),
    splitType: text("split_type").notNull(),
    // Present only when the expense was worked out item by item. The split
    // type stays "exact", because exact amounts are what this produces.
    itemization: jsonb("itemization").$type<StoredItemization>(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index("expenses_group_id_idx").on(t.groupId),
    check("expenses_amount_positive_check", sql`${t.amountCents} > 0`),
    check(
      "expenses_split_type_check",
      sql`${t.splitType} IN ('equal', 'exact', 'percentage')`
    ),
  ]
);

export const expenseShares = pgTable(
  "expense_shares",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    expenseId: uuid("expense_id")
      .notNull()
      .references(() => expenses.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    owedCents: integer("owed_cents").notNull(),
    // How many shares of an equal split this row pays for: their own, plus
    // one for every guest they sponsor and every member they cover. Stored
    // rather than inferred, because rounding means a doubled share is not
    // exactly twice a single one and the edit form has to round-trip.
    // Always 1 for exact and percentage splits, where it carries no meaning.
    shareCount: integer("share_count").notNull().default(1),
    // Set when another member is paying this member's share. The row stays so
    // the expense still shows they were there, owing nothing.
    coveredBy: uuid("covered_by").references(() => users.id),
  },
  (t) => [
    unique("expense_shares_expense_user_unique").on(t.expenseId, t.userId),
    index("expense_shares_user_id_idx").on(t.userId),
    check("expense_shares_owed_non_negative_check", sql`${t.owedCents} >= 0`),
    check(
      "expense_shares_share_count_non_negative_check",
      sql`${t.shareCount} >= 0`
    ),
    check(
      "expense_shares_covered_not_self_check",
      sql`${t.coveredBy} IS NULL OR ${t.coveredBy} <> ${t.userId}`
    ),
    // A covered member pays nothing, by definition. Enforced here so no code
    // path can leave a row that claims to be covered and still owes money.
    check(
      "expense_shares_covered_pays_nothing_check",
      sql`${t.coveredBy} IS NULL OR (${t.shareCount} = 0 AND ${t.owedCents} = 0)`
    ),
  ]
);

// Someone on the trip who has no Squared account. A guest never owes money
// themselves — they have no way to pay it — so their portion of an expense is
// folded into their sponsor's expense_shares row. That is what keeps the
// balance engine, debt simplification and Stripe payouts untouched by this:
// downstream, a sponsor simply owes more.
export const groupGuests = pgTable(
  "group_guests",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    groupId: uuid("group_id")
      .notNull()
      .references(() => groups.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    sponsorUserId: uuid("sponsor_user_id")
      .notNull()
      .references(() => users.id),
    // Guests are archived, never deleted. Their share is already baked into
    // the owed_cents of past expenses, and the name is the only thing that
    // makes those rows readable a month later.
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index("group_guests_group_id_idx").on(t.groupId),
    index("group_guests_sponsor_user_id_idx").on(t.sponsorUserId),
  ]
);

// Which guests were counted in a given expense. Needed so editing an expense
// round-trips, and so the expense detail can name who the extra shares were
// for instead of showing a bare multiplier.
export const expenseGuestShares = pgTable(
  "expense_guest_shares",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    expenseId: uuid("expense_id")
      .notNull()
      .references(() => expenses.id, { onDelete: "cascade" }),
    guestId: uuid("guest_id")
      .notNull()
      .references(() => groupGuests.id),
    // Snapshot of who covered this guest when the expense was recorded. A
    // guest's sponsor can be reassigned later; what the ledger charged then
    // must not move with it.
    sponsorUserId: uuid("sponsor_user_id")
      .notNull()
      .references(() => users.id),
  },
  (t) => [
    unique("expense_guest_shares_expense_guest_unique").on(
      t.expenseId,
      t.guestId
    ),
    index("expense_guest_shares_guest_id_idx").on(t.guestId),
  ]
);

// group_id intentionally does NOT cascade: settlements are money-movement
// records and must survive attempts to delete their group.
export const settlements = pgTable(
  "settlements",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    groupId: uuid("group_id")
      .notNull()
      .references(() => groups.id),
    fromUser: uuid("from_user")
      .notNull()
      .references(() => users.id),
    toUser: uuid("to_user")
      .notNull()
      .references(() => users.id),
    amountCents: integer("amount_cents").notNull(),
    method: text("method").notNull().default("stripe"),
    // The Checkout session is created with the settlement and is the
    // correlation key for webhooks; the payment intent and transfer ids only
    // become known once the payer completes checkout.
    stripeCheckoutSessionId: text("stripe_checkout_session_id").unique(),
    stripePaymentIntentId: text("stripe_payment_intent_id").unique(),
    stripeTransferId: text("stripe_transfer_id").unique(),
    // "us_bank_account" or "card", from the completed Checkout session, so
    // history can say which a Stripe settlement was.
    stripePaymentMethodType: text("stripe_payment_method_type"),
    // ACH only: the fee the payer paid on top of the debt. amount_cents stays
    // the debt alone, so balances never see the fee.
    feeCents: integer("fee_cents"),
    // Which app a payment_app settlement went through.
    paymentApp: text("payment_app"),
    status: text("status").notNull().default("pending"),
    // Who confirmed, declined or canceled a payment_app settlement, and when.
    resolvedBy: uuid("resolved_by").references(() => users.id),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    declineReason: text("decline_reason"),
    // When the payee was reminded about a payment still waiting for them.
    // Set once, so the daily reminder job sends one reminder per payment.
    reminderSentAt: timestamp("reminder_sent_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index("settlements_group_id_idx").on(t.groupId),
    index("settlements_from_user_idx").on(t.fromUser),
    index("settlements_to_user_idx").on(t.toUser),
    check("settlements_amount_positive_check", sql`${t.amountCents} > 0`),
    check("settlements_distinct_parties_check", sql`${t.fromUser} <> ${t.toUser}`),
    check(
      "settlements_status_check",
      sql`${t.status} IN ('pending', 'processing', 'succeeded', 'failed', 'awaiting_confirmation', 'declined', 'canceled', 'reversed')`
    ),
    check(
      "settlements_method_check",
      sql`${t.method} IN ('stripe', 'cash', 'payment_app')`
    ),
    check(
      "settlements_payment_app_check",
      sql`${t.paymentApp} IS NULL OR ${t.paymentApp} IN ('venmo', 'cashapp', 'zelle')`
    ),
    // A payment_app settlement names its app, and nothing else does.
    check(
      "settlements_payment_app_matches_method_check",
      sql`(${t.method} = 'payment_app') = (${t.paymentApp} IS NOT NULL)`
    ),
    check(
      "settlements_fee_non_negative_check",
      sql`${t.feeCents} IS NULL OR ${t.feeCents} >= 0`
    ),
    // Fees and payment method types only exist on Stripe payments.
    check(
      "settlements_stripe_fields_check",
      sql`(${t.feeCents} IS NULL AND ${t.stripePaymentMethodType} IS NULL) OR ${t.method} = 'stripe'`
    ),
    // Each method has its own vocabulary of outcomes. Payee confirmation
    // exists only for payment apps; reversal only for Stripe.
    check(
      "settlements_payment_app_status_check",
      sql`${t.method} <> 'payment_app' OR ${t.status} IN ('awaiting_confirmation', 'succeeded', 'declined', 'canceled')`
    ),
    check(
      "settlements_confirmation_statuses_check",
      sql`${t.status} NOT IN ('awaiting_confirmation', 'declined', 'canceled') OR ${t.method} = 'payment_app'`
    ),
    check(
      "settlements_reversed_check",
      sql`${t.status} <> 'reversed' OR ${t.method} = 'stripe'`
    ),
    // A payment_app settlement is resolved exactly when it has left
    // awaiting_confirmation, and the record says by whom and when.
    check(
      "settlements_resolution_check",
      sql`(${t.resolvedBy} IS NULL) = (${t.resolvedAt} IS NULL)
        AND (${t.resolvedAt} IS NULL OR ${t.method} = 'payment_app')
        AND (${t.method} <> 'payment_app' OR (${t.status} = 'awaiting_confirmation') = (${t.resolvedAt} IS NULL))`
    ),
    check(
      "settlements_decline_reason_check",
      sql`${t.declineReason} IS NULL OR (${t.status} = 'declined' AND char_length(${t.declineReason}) <= 200)`
    ),
    // One unconfirmed payment-app claim per payer and payee in a group, so
    // the payee's inbox stays readable and a payer can't pile up claims.
    // Enforced here, not only in the route, so two concurrent requests can't
    // both get through.
    // The daily reminder job's query: payments still awaiting confirmation
    // that haven't been reminded about.
    index("settlements_awaiting_reminder_idx")
      .on(t.createdAt)
      .where(sql`${t.status} = 'awaiting_confirmation' AND ${t.reminderSentAt} IS NULL`),
    uniqueIndex("settlements_one_open_payment_app_idx")
      .on(t.groupId, t.fromUser, t.toUser)
      .where(sql`${t.status} = 'awaiting_confirmation'`),
  ]
);

// "Remind them": the last time someone asked a member to add a way to get
// paid, per group and pair. Kept in the database rather than the in-process
// rate limiter, because "once a day" has to hold across every serverless
// instance, not just the one that happened to take the request.
export const handleReminders = pgTable(
  "handle_reminders",
  {
    groupId: uuid("group_id")
      .notNull()
      .references(() => groups.id, { onDelete: "cascade" }),
    fromUser: uuid("from_user")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    toUser: uuid("to_user")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    lastSentAt: timestamp("last_sent_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.groupId, t.fromUser, t.toUser] }),
    check("handle_reminders_distinct_check", sql`${t.fromUser} <> ${t.toUser}`),
  ]
);

// Idempotency ledger for Stripe webhooks. Handlers INSERT ... ON CONFLICT DO
// NOTHING on the event id and skip processing when the row already existed.
//
// Only the id and type are stored. Event payloads carry personal data
// (names, addresses, bank details) that Stripe already retains and exposes in
// its dashboard, so copying them here would add compliance surface without
// adding capability.
export const stripeEvents = pgTable("stripe_events", {
  id: text("id").primaryKey(),
  type: text("type").notNull(),
  processedAt: timestamp("processed_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});
