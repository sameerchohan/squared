CREATE TABLE "handle_reminders" (
	"group_id" uuid NOT NULL,
	"from_user" uuid NOT NULL,
	"to_user" uuid NOT NULL,
	"last_sent_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "handle_reminders_group_id_from_user_to_user_pk" PRIMARY KEY("group_id","from_user","to_user"),
	CONSTRAINT "handle_reminders_distinct_check" CHECK ("handle_reminders"."from_user" <> "handle_reminders"."to_user")
);
--> statement-breakpoint
ALTER TABLE "settlements" ADD COLUMN "reminder_sent_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "handle_reminders" ADD CONSTRAINT "handle_reminders_group_id_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "handle_reminders" ADD CONSTRAINT "handle_reminders_from_user_users_id_fk" FOREIGN KEY ("from_user") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "handle_reminders" ADD CONSTRAINT "handle_reminders_to_user_users_id_fk" FOREIGN KEY ("to_user") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "settlements_awaiting_reminder_idx" ON "settlements" USING btree ("created_at") WHERE "settlements"."status" = 'awaiting_confirmation' AND "settlements"."reminder_sent_at" IS NULL;