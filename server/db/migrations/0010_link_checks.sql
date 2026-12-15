CREATE TABLE "link_checks" (
	"url" text PRIMARY KEY NOT NULL,
	"ok" boolean NOT NULL,
	"link_status" text NOT NULL,
	"detail" text,
	"archive_url" text,
	"checked_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
-- Carry over the old link-healing table (live links that have an archive copy), then drop it.
DO $$
BEGIN
  IF to_regclass('public.backup_links') IS NOT NULL THEN
    INSERT INTO "link_checks" (url, ok, link_status, archive_url, checked_at)
    SELECT url, NOT is_dead, CASE WHEN is_dead THEN 'invalid' ELSE 'probably_valid' END, archive_url, COALESCE(checked_at, now())
    FROM backup_links
    ON CONFLICT (url) DO NOTHING;
    DROP TABLE backup_links;
  END IF;
END $$;
