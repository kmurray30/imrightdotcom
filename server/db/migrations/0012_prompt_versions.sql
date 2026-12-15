CREATE TABLE "prompt_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"stage" integer NOT NULL,
	"prompt_hash" text NOT NULL,
	"system_prompt" text NOT NULL,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "prompt_versions_stage_check" CHECK ("prompt_versions"."stage" IN (1, 5, 7))
);
--> statement-breakpoint
CREATE TABLE "prompt_versions_backfill" (
	"id" integer PRIMARY KEY NOT NULL,
	"last_article_id" uuid,
	"done" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "prompt_versions_stage_hash_key" ON "prompt_versions" USING btree ("stage","prompt_hash");