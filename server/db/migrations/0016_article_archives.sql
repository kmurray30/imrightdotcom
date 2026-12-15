CREATE TABLE "article_archives" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"batch" text NOT NULL,
	"article_id" uuid NOT NULL,
	"claim_text" text NOT NULL,
	"article_data" jsonb NOT NULL,
	"debug_data" jsonb,
	"listing_status" text,
	"listing_reason" text,
	"listing_decided_by" text,
	"listing_rules_version" text,
	"article_updated_at" timestamp with time zone,
	"archived_at" timestamp with time zone DEFAULT now() NOT NULL,
	"status" text DEFAULT 'running' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"error" text,
	"cost_usd" real,
	"finished_at" timestamp with time zone,
	CONSTRAINT "article_archives_status_check" CHECK ("article_archives"."status" in ('running', 'done', 'failed'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "article_archives_batch_article_idx" ON "article_archives" USING btree ("batch","article_id");