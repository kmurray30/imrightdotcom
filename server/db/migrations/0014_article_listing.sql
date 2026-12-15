-- Articles made before this stay listed until the editor's background pass (server/data/listing.js)
-- judges them, so the feed never empties; new articles start pending.
ALTER TABLE "articles" ADD COLUMN "listing_status" text DEFAULT 'listed' NOT NULL;--> statement-breakpoint
ALTER TABLE "articles" ALTER COLUMN "listing_status" SET DEFAULT 'pending';--> statement-breakpoint
ALTER TABLE "articles" ADD COLUMN "listing_reason" text;--> statement-breakpoint
ALTER TABLE "articles" ADD COLUMN "listing_decided_by" text;--> statement-breakpoint
ALTER TABLE "articles" ADD COLUMN "listing_decided_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "articles_listed_idx" ON "articles" USING btree ("created_at" DESC NULLS LAST) WHERE "articles"."is_public" = true and "articles"."listing_status" = 'listed';--> statement-breakpoint
ALTER TABLE "articles" ADD CONSTRAINT "articles_listing_status_check" CHECK ("articles"."listing_status" in ('pending', 'listed', 'hidden'));