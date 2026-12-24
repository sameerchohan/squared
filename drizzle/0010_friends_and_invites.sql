CREATE TABLE "friend_prefs" (
	"user_id" uuid NOT NULL,
	"friend_id" uuid NOT NULL,
	"hidden_from_suggestions" boolean DEFAULT false NOT NULL,
	CONSTRAINT "friend_prefs_user_id_friend_id_pk" PRIMARY KEY("user_id","friend_id"),
	CONSTRAINT "friend_prefs_distinct_check" CHECK ("friend_prefs"."user_id" <> "friend_prefs"."friend_id")
);
--> statement-breakpoint
CREATE TABLE "friendships" (
	"user_low_id" uuid NOT NULL,
	"user_high_id" uuid NOT NULL,
	"status" text NOT NULL,
	"requested_by" uuid,
	"source" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"accepted_at" timestamp with time zone,
	"last_interaction_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "friendships_user_low_id_user_high_id_pk" PRIMARY KEY("user_low_id","user_high_id"),
	CONSTRAINT "friendships_ordered_pair_check" CHECK ("friendships"."user_low_id" < "friendships"."user_high_id"),
	CONSTRAINT "friendships_status_check" CHECK ("friendships"."status" IN ('pending', 'accepted')),
	CONSTRAINT "friendships_source_check" CHECK ("friendships"."source" IN ('shared_group', 'request')),
	CONSTRAINT "friendships_request_shape_check" CHECK (("friendships"."source" = 'request' AND "friendships"."requested_by" IS NOT NULL) OR ("friendships"."source" = 'shared_group' AND "friendships"."status" = 'accepted')),
	CONSTRAINT "friendships_accepted_at_check" CHECK (("friendships"."status" = 'accepted') = ("friendships"."accepted_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "group_invitations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"group_id" uuid NOT NULL,
	"inviter_id" uuid,
	"invitee_email" text NOT NULL,
	"invitee_user_id" uuid,
	"status" text DEFAULT 'pending' NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"responded_at" timestamp with time zone,
	CONSTRAINT "group_invitations_status_check" CHECK ("group_invitations"."status" IN ('pending', 'accepted', 'declined', 'canceled', 'suppressed')),
	CONSTRAINT "group_invitations_email_check" CHECK ("group_invitations"."invitee_email" = lower(btrim("group_invitations"."invitee_email")) AND position('@' in "group_invitations"."invitee_email") > 1),
	CONSTRAINT "group_invitations_responded_check" CHECK (("group_invitations"."status" IN ('pending', 'suppressed')) = ("group_invitations"."responded_at" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "group_invite_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"group_id" uuid NOT NULL,
	"created_by" uuid,
	"code_hash" text NOT NULL,
	"max_uses" integer DEFAULT 25 NOT NULL,
	"use_count" integer DEFAULT 0 NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "group_invite_links_code_hash_unique" UNIQUE("code_hash"),
	CONSTRAINT "group_invite_links_uses_check" CHECK ("group_invite_links"."max_uses" BETWEEN 1 AND 50 AND "group_invite_links"."use_count" BETWEEN 0 AND "group_invite_links"."max_uses"),
	CONSTRAINT "group_invite_links_hash_check" CHECK ("group_invite_links"."code_hash" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "user_blocks" (
	"blocker_id" uuid NOT NULL,
	"blocked_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_blocks_blocker_id_blocked_id_pk" PRIMARY KEY("blocker_id","blocked_id"),
	CONSTRAINT "user_blocks_distinct_check" CHECK ("user_blocks"."blocker_id" <> "user_blocks"."blocked_id")
);
--> statement-breakpoint
ALTER TABLE "expense_shares" ADD COLUMN "invitation_id" uuid;--> statement-breakpoint
ALTER TABLE "groups" ADD COLUMN "emoji" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "invite_privacy" text DEFAULT 'anyone' NOT NULL;--> statement-breakpoint
ALTER TABLE "friend_prefs" ADD CONSTRAINT "friend_prefs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "friend_prefs" ADD CONSTRAINT "friend_prefs_friend_id_users_id_fk" FOREIGN KEY ("friend_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "friendships" ADD CONSTRAINT "friendships_user_low_id_users_id_fk" FOREIGN KEY ("user_low_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "friendships" ADD CONSTRAINT "friendships_user_high_id_users_id_fk" FOREIGN KEY ("user_high_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "friendships" ADD CONSTRAINT "friendships_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_invitations" ADD CONSTRAINT "group_invitations_group_id_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_invitations" ADD CONSTRAINT "group_invitations_inviter_id_users_id_fk" FOREIGN KEY ("inviter_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_invitations" ADD CONSTRAINT "group_invitations_invitee_user_id_users_id_fk" FOREIGN KEY ("invitee_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_invite_links" ADD CONSTRAINT "group_invite_links_group_id_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_invite_links" ADD CONSTRAINT "group_invite_links_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_blocks" ADD CONSTRAINT "user_blocks_blocker_id_users_id_fk" FOREIGN KEY ("blocker_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_blocks" ADD CONSTRAINT "user_blocks_blocked_id_users_id_fk" FOREIGN KEY ("blocked_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "friendships_user_high_idx" ON "friendships" USING btree ("user_high_id");--> statement-breakpoint
CREATE UNIQUE INDEX "group_invitations_one_pending_idx" ON "group_invitations" USING btree ("group_id","invitee_email") WHERE "group_invitations"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "group_invitations_invitee_user_idx" ON "group_invitations" USING btree ("invitee_user_id") WHERE "group_invitations"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "group_invitations_invitee_email_idx" ON "group_invitations" USING btree ("invitee_email") WHERE "group_invitations"."status" = 'pending';--> statement-breakpoint
CREATE UNIQUE INDEX "group_invite_links_one_active_idx" ON "group_invite_links" USING btree ("group_id") WHERE "group_invite_links"."revoked_at" IS NULL;--> statement-breakpoint
CREATE INDEX "user_blocks_blocked_idx" ON "user_blocks" USING btree ("blocked_id");--> statement-breakpoint
ALTER TABLE "expense_shares" ADD CONSTRAINT "expense_shares_invitation_id_group_invitations_id_fk" FOREIGN KEY ("invitation_id") REFERENCES "public"."group_invitations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "groups" ADD CONSTRAINT "groups_emoji_check" CHECK ("groups"."emoji" IS NULL OR char_length("groups"."emoji") BETWEEN 1 AND 16);--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_invite_privacy_check" CHECK ("users"."invite_privacy" IN ('anyone', 'friends_only'));--> statement-breakpoint
-- Backfill: everyone who already shares a group becomes friends, so quick
-- add is useful from the first day. Idempotent.
INSERT INTO "friendships" ("user_low_id", "user_high_id", "status", "source", "accepted_at", "last_interaction_at")
SELECT a."user_id", b."user_id", 'accepted', 'shared_group', now(), max(greatest(a."joined_at", b."joined_at"))
FROM "group_members" a
JOIN "group_members" b ON b."group_id" = a."group_id" AND a."user_id" < b."user_id"
JOIN "groups" g ON g."id" = a."group_id" AND g."deleted_at" IS NULL
GROUP BY a."user_id", b."user_id"
ON CONFLICT DO NOTHING;
