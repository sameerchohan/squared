import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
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
// Not in this list, because no payer starts one: "received", recorded by the
// person paid that it reached them some other way (settlements/received).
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
    // Who may invite this person to a group: anyone who knows their email
    // (the default) or only their friends. Enforced silently: an invite that
    // isn't allowed is stored as suppressed and never shown to them.
    invitePrivacy: text("invite_privacy").notNull().default("anyone"),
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
    check("users_invite_privacy_check", sql`${t.invitePrivacy} IN ('anyone', 'friends_only')`),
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
    // Optional, shown beside the name: one emoji (which can be several code
    // points, e.g. a flag or a skin tone), so the cap is generous.
    emoji: text("emoji"),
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
    check("groups_emoji_check", sql`${t.emoji} IS NULL OR char_length(${t.emoji}) BETWEEN 1 AND 16`),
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
    // Set when this share belongs to someone invited but not yet joined.
    // The share counts toward balances while that invitation is pending or
    // accepted; if it's declined, canceled or expires, it stops counting (the
    // payer covers it) and the expense is flagged for a re-split.
    invitationId: uuid("invitation_id").references((): AnyPgColumn => groupInvitations.id, { onDelete: "set null" }),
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
    // "received": recorded by the person who was paid (to_user), that the
    // money reached them some other way. Counts at once: they're the one
    // who'd know, and it can only lower what they're owed.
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
      sql`${t.method} IN ('stripe', 'cash', 'payment_app', 'received')`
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

// People you've split with, and people you've added. One row per pair, stored
// with the lower id first, so (A, B) and (B, A) can't both exist.
//  - source 'shared_group': both were active members of the same group;
//    created accepted, automatically.
//  - source 'request': one sent a friend request; pending until accepted.
export const friendships = pgTable(
  "friendships",
  {
    userLowId: uuid("user_low_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    userHighId: uuid("user_high_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    status: text("status").notNull(),
    requestedBy: uuid("requested_by").references(() => users.id, { onDelete: "set null" }),
    source: text("source").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    lastInteractionAt: timestamp("last_interaction_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.userLowId, t.userHighId] }),
    check("friendships_ordered_pair_check", sql`${t.userLowId} < ${t.userHighId}`),
    check("friendships_status_check", sql`${t.status} IN ('pending', 'accepted')`),
    check("friendships_source_check", sql`${t.source} IN ('shared_group', 'request')`),
    // A request always has a sender; an automatic friendship never pends.
    check(
      "friendships_request_shape_check",
      sql`(${t.source} = 'request' AND ${t.requestedBy} IS NOT NULL) OR (${t.source} = 'shared_group' AND ${t.status} = 'accepted')`
    ),
    check("friendships_accepted_at_check", sql`(${t.status} = 'accepted') = (${t.acceptedAt} IS NOT NULL)`),
    index("friendships_user_high_idx").on(t.userHighId),
  ]
);

// One person's view of one friend. Hiding someone from suggestions is
// one-sided and private: the friend never knows.
export const friendPrefs = pgTable(
  "friend_prefs",
  {
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    friendId: uuid("friend_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    hiddenFromSuggestions: boolean("hidden_from_suggestions").notNull().default(false),
  },
  (t) => [primaryKey({ columns: [t.userId, t.friendId] }), check("friend_prefs_distinct_check", sql`${t.userId} <> ${t.friendId}`)]
);

// Silent blocks: the blocked person is never told, and nothing they send
// reaches the blocker.
export const userBlocks = pgTable(
  "user_blocks",
  {
    blockerId: uuid("blocker_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    blockedId: uuid("blocked_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.blockerId, t.blockedId] }), check("user_blocks_distinct_check", sql`${t.blockerId} <> ${t.blockedId}`), index("user_blocks_blocked_idx").on(t.blockedId)]
);

// An invitation to join a group. Shown in-app only, never emailed: to the
// invited friend directly, or, for a typed email, to whoever has a verified
// account at that address. Nobody becomes a member until they accept.
// "expired" is derived at read time from expires_at; the stored status stays
// pending until something acts on it.
export const groupInvitations = pgTable(
  "group_invitations",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    groupId: uuid("group_id").notNull().references(() => groups.id, { onDelete: "cascade" }),
    inviterId: uuid("inviter_id").references(() => users.id, { onDelete: "set null" }),
    // Trimmed and lowercased. Always set, even for a friend invited by id,
    // so one pending invite per group and address can be enforced.
    inviteeEmail: text("invitee_email").notNull(),
    // Known when the invitee was picked as a friend; null for a typed email
    // until someone with a verified account at that address shows up.
    inviteeUserId: uuid("invitee_user_id").references(() => users.id, { onDelete: "cascade" }),
    status: text("status").notNull().default("pending"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    respondedAt: timestamp("responded_at", { withTimezone: true }),
  },
  (t) => [
    check(
      "group_invitations_status_check",
      sql`${t.status} IN ('pending', 'accepted', 'declined', 'canceled', 'suppressed')`
    ),
    check("group_invitations_email_check", sql`${t.inviteeEmail} = lower(btrim(${t.inviteeEmail})) AND position('@' in ${t.inviteeEmail}) > 1`),
    check("group_invitations_responded_check", sql`(${t.status} IN ('pending', 'suppressed')) = (${t.respondedAt} IS NULL)`),
    uniqueIndex("group_invitations_one_pending_idx").on(t.groupId, t.inviteeEmail).where(sql`${t.status} = 'pending'`),
    index("group_invitations_invitee_user_idx").on(t.inviteeUserId).where(sql`${t.status} = 'pending'`),
    index("group_invitations_invitee_email_idx").on(t.inviteeEmail).where(sql`${t.status} = 'pending'`),
  ]
);

// The group's shareable link. Opening it while signed in joins the group;
// there's no approval step (Sameer's call: having the link is consent
// enough). It still expires, has a use limit, and can be reset, which
// revokes it at once. Only a hash of the code is stored.
export const groupInviteLinks = pgTable(
  "group_invite_links",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    groupId: uuid("group_id").notNull().references(() => groups.id, { onDelete: "cascade" }),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    codeHash: text("code_hash").notNull().unique(),
    // The code itself, encrypted with a key derived from the server secret,
    // so any member can show the group's current link again. The hash is
    // what lookups use; a copy of the database alone can't produce a link.
    codeCiphertext: text("code_ciphertext").notNull(),
    maxUses: integer("max_uses").notNull().default(25),
    useCount: integer("use_count").notNull().default(0),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("group_invite_links_one_active_idx").on(t.groupId).where(sql`${t.revokedAt} IS NULL`),
    check("group_invite_links_uses_check", sql`${t.maxUses} BETWEEN 1 AND 50 AND ${t.useCount} BETWEEN 0 AND ${t.maxUses}`),
    check("group_invite_links_hash_check", sql`${t.codeHash} ~ '^[0-9a-f]{64}$'`),
  ]
);

// A friend request, made by typing someone's email. Like a typed group
// invite, it's addressed to the email rather than an account, so asking
// for an address with no account looks and counts exactly like asking for
// one with an account. It shows only to whoever has verified that address.
// The sender is never told about a decline: their request reads "Sent"
// until it lapses. Suppressed requests (the recipient has blocked the
// sender) are stored and counted, but never shown.
export const friendRequests = pgTable(
  "friend_requests",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    requesterId: uuid("requester_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    // Trimmed and lowercased.
    email: text("email").notNull(),
    status: text("status").notNull().default("pending"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    respondedAt: timestamp("responded_at", { withTimezone: true }),
  },
  (t) => [
    check("friend_requests_status_check", sql`${t.status} IN ('pending', 'accepted', 'declined', 'canceled', 'suppressed')`),
    check("friend_requests_email_check", sql`${t.email} = lower(btrim(${t.email})) AND position('@' in ${t.email}) > 1`),
    check("friend_requests_responded_check", sql`(${t.status} IN ('pending', 'suppressed')) = (${t.respondedAt} IS NULL)`),
    uniqueIndex("friend_requests_one_open_idx").on(t.requesterId, t.email).where(sql`${t.status} IN ('pending', 'suppressed')`),
    index("friend_requests_email_idx").on(t.email).where(sql`${t.status} = 'pending'`),
    index("friend_requests_requester_created_idx").on(t.requesterId, t.createdAt),
  ]
);
