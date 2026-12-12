ALTER TABLE "settlements" DROP CONSTRAINT "settlements_status_check";--> statement-breakpoint
ALTER TABLE "settlements" DROP CONSTRAINT "settlements_method_check";--> statement-breakpoint
ALTER TABLE "groups" ADD COLUMN "manual_settlement_mode" text DEFAULT 'trust' NOT NULL;--> statement-breakpoint
ALTER TABLE "groups" ADD COLUMN "ach_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "settlements" ADD COLUMN "stripe_payment_method_type" text;--> statement-breakpoint
ALTER TABLE "settlements" ADD COLUMN "fee_cents" integer;--> statement-breakpoint
ALTER TABLE "settlements" ADD COLUMN "payment_app" text;--> statement-breakpoint
ALTER TABLE "settlements" ADD COLUMN "resolved_by" uuid;--> statement-breakpoint
ALTER TABLE "settlements" ADD COLUMN "resolved_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "settlements" ADD COLUMN "decline_reason" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "venmo_username" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "cashapp_cashtag" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "phone_e164" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "zelle_contact" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "preferred_payment_app" text;--> statement-breakpoint
ALTER TABLE "settlements" ADD CONSTRAINT "settlements_resolved_by_users_id_fk" FOREIGN KEY ("resolved_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "settlements_one_open_payment_app_idx" ON "settlements" USING btree ("group_id","from_user","to_user") WHERE "settlements"."status" = 'awaiting_confirmation';--> statement-breakpoint
ALTER TABLE "groups" ADD CONSTRAINT "groups_manual_settlement_mode_check" CHECK ("groups"."manual_settlement_mode" IN ('none', 'trust', 'payment_app'));--> statement-breakpoint
ALTER TABLE "groups" ADD CONSTRAINT "groups_has_settlement_option_check" CHECK ("groups"."manual_settlement_mode" <> 'none' OR "groups"."ach_enabled");--> statement-breakpoint
ALTER TABLE "settlements" ADD CONSTRAINT "settlements_payment_app_check" CHECK ("settlements"."payment_app" IS NULL OR "settlements"."payment_app" IN ('venmo', 'cashapp', 'zelle'));--> statement-breakpoint
ALTER TABLE "settlements" ADD CONSTRAINT "settlements_payment_app_matches_method_check" CHECK (("settlements"."method" = 'payment_app') = ("settlements"."payment_app" IS NOT NULL));--> statement-breakpoint
ALTER TABLE "settlements" ADD CONSTRAINT "settlements_fee_non_negative_check" CHECK ("settlements"."fee_cents" IS NULL OR "settlements"."fee_cents" >= 0);--> statement-breakpoint
ALTER TABLE "settlements" ADD CONSTRAINT "settlements_stripe_fields_check" CHECK (("settlements"."fee_cents" IS NULL AND "settlements"."stripe_payment_method_type" IS NULL) OR "settlements"."method" = 'stripe');--> statement-breakpoint
ALTER TABLE "settlements" ADD CONSTRAINT "settlements_payment_app_status_check" CHECK ("settlements"."method" <> 'payment_app' OR "settlements"."status" IN ('awaiting_confirmation', 'succeeded', 'declined', 'canceled'));--> statement-breakpoint
ALTER TABLE "settlements" ADD CONSTRAINT "settlements_confirmation_statuses_check" CHECK ("settlements"."status" NOT IN ('awaiting_confirmation', 'declined', 'canceled') OR "settlements"."method" = 'payment_app');--> statement-breakpoint
ALTER TABLE "settlements" ADD CONSTRAINT "settlements_reversed_check" CHECK ("settlements"."status" <> 'reversed' OR "settlements"."method" = 'stripe');--> statement-breakpoint
ALTER TABLE "settlements" ADD CONSTRAINT "settlements_resolution_check" CHECK (("settlements"."resolved_by" IS NULL) = ("settlements"."resolved_at" IS NULL)
        AND ("settlements"."resolved_at" IS NULL OR "settlements"."method" = 'payment_app')
        AND ("settlements"."method" <> 'payment_app' OR ("settlements"."status" = 'awaiting_confirmation') = ("settlements"."resolved_at" IS NULL)));--> statement-breakpoint
ALTER TABLE "settlements" ADD CONSTRAINT "settlements_decline_reason_check" CHECK ("settlements"."decline_reason" IS NULL OR ("settlements"."status" = 'declined' AND char_length("settlements"."decline_reason") <= 200));--> statement-breakpoint
ALTER TABLE "settlements" ADD CONSTRAINT "settlements_status_check" CHECK ("settlements"."status" IN ('pending', 'processing', 'succeeded', 'failed', 'awaiting_confirmation', 'declined', 'canceled', 'reversed'));--> statement-breakpoint
ALTER TABLE "settlements" ADD CONSTRAINT "settlements_method_check" CHECK ("settlements"."method" IN ('stripe', 'cash', 'payment_app'));--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_venmo_username_check" CHECK ("users"."venmo_username" IS NULL OR "users"."venmo_username" ~ '^[A-Za-z0-9_-]{5,30}$');--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_cashapp_cashtag_check" CHECK ("users"."cashapp_cashtag" IS NULL OR "users"."cashapp_cashtag" ~ '^[A-Za-z][A-Za-z0-9_]{0,19}$');--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_phone_e164_check" CHECK ("users"."phone_e164" IS NULL OR "users"."phone_e164" ~ '^[+][1-9][0-9]{7,14}$');--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_zelle_contact_check" CHECK ("users"."zelle_contact" IS NULL OR char_length("users"."zelle_contact") BETWEEN 3 AND 254);--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_preferred_payment_app_check" CHECK ("users"."preferred_payment_app" IS NULL OR "users"."preferred_payment_app" IN ('venmo', 'cashapp', 'zelle'));