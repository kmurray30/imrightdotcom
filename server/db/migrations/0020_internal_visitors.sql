CREATE TABLE "internal_visitors" (
	"id" uuid PRIMARY KEY NOT NULL,
	"reason" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
-- The guests of the scripted tests run against the live site on 2026-12-23. The windows (UTC) are those of the
-- requests from node, curl and headless browsers in the request log; nobody else made an article in them.
INSERT INTO "internal_visitors" ("id", "reason")
SELECT DISTINCT made.person, 'automated' FROM (
	SELECT owner_user_id AS person, created_at AS at FROM pipeline_runs
	UNION ALL SELECT owner_user_id, created_at FROM articles
) made
JOIN users ON users.id = made.person AND users.is_guest
JOIN (VALUES
	('2026-12-23 13:35:30+00'::timestamptz, '2026-12-23 13:38:00+00'::timestamptz),
	('2026-12-23 13:51:30+00', '2026-12-23 13:58:00+00'),
	('2026-12-23 13:59:55+00', '2026-12-23 14:02:00+00'),
	('2026-12-23 14:13:50+00', '2026-12-23 14:16:00+00'),
	('2026-12-23 14:20:30+00', '2026-12-23 14:22:00+00'),
	('2026-12-23 15:09:00+00', '2026-12-23 15:11:00+00'),
	('2026-12-23 20:39:10+00', '2026-12-23 20:41:00+00'),
	('2026-12-23 21:27:20+00', '2026-12-23 21:29:00+00')
) AS tests(started, ended) ON made.at BETWEEN tests.started AND tests.ended
ON CONFLICT DO NOTHING;
