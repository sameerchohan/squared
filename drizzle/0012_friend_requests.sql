CREATE TABLE "friend_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"requester_id" uuid NOT NULL,
	"email" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"responded_at" timestamp with time zone,
	CONSTRAINT "friend_requests_status_check" CHECK ("friend_requests"."status" IN ('pending', 'accepted', 'declined', 'canceled', 'suppressed')),
	CONSTRAINT "friend_requests_email_check" CHECK ("friend_requests"."email" = lower(btrim("friend_requests"."email")) AND position('@' in "friend_requests"."email") > 1),
	CONSTRAINT "friend_requests_responded_check" CHECK (("friend_requests"."status" IN ('pending', 'suppressed')) = ("friend_requests"."responded_at" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "friend_requests" ADD CONSTRAINT "friend_requests_requester_id_users_id_fk" FOREIGN KEY ("requester_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "friend_requests_one_open_idx" ON "friend_requests" USING btree ("requester_id","email") WHERE "friend_requests"."status" IN ('pending', 'suppressed');--> statement-breakpoint
CREATE INDEX "friend_requests_email_idx" ON "friend_requests" USING btree ("email") WHERE "friend_requests"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "friend_requests_requester_created_idx" ON "friend_requests" USING btree ("requester_id","created_at");