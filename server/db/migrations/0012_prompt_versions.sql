CREATE TABLE "prompt_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"stage" integer NOT NULL,
	"prompt_hash" text NOT NULL,
	"system_prompt" text NOT NULL,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "prompt_versions_stage_check" CHECK ("prompt_versions"."stage" IN (1, 5, 7))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "prompt_versions_stage_hash_key" ON "prompt_versions" USING btree ("stage","prompt_hash");--> statement-breakpoint
-- History for articles made before this table existed: the system prompt each LLM stage used is
-- in that article's stored raw input. first_seen_at is the earliest article made with it. The
-- hash matches pipeline/workshop/prompts.js's hashPrompt().
INSERT INTO "prompt_versions" ("stage", "prompt_hash", "system_prompt", "first_seen_at")
SELECT stage, encode(sha256(convert_to(prompt, 'UTF8')), 'hex'), prompt, min(created_at)
FROM (
  SELECT 1 AS stage, debug_data->'conspiratorRawInput'->'anglesMessages'->0 AS message, created_at FROM pipeline_debug
  UNION ALL
  SELECT 5, debug_data->'tabloidRawInput'->'messages'->0, created_at FROM pipeline_debug
  UNION ALL
  SELECT 7, debug_data->'counterarguerRawInput'->'sections'->0->'messages'->0, created_at FROM pipeline_debug
) AS used(stage, message, created_at)
CROSS JOIN LATERAL (SELECT message->>'content' AS prompt) AS p
WHERE message->>'role' = 'system' AND prompt IS NOT NULL AND prompt <> ''
GROUP BY stage, prompt
ON CONFLICT DO NOTHING;
