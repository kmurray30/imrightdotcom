# Database archive

A complete copy of the production database as files, and the way back. Made so the self-hosted Wikipedia index (about 110 GB in Postgres and 4 GB of RAM) can be switched off and brought back later.

**In the archive:** every table with all its rows (the site's own and the `wiki_*` ones), indexes, constraints, sequences, extension versions and server settings, the query embedding model (`extras/hf-models.tar`) and the code with its history (`extras/imrightdotcom.bundle`). **Not in it:** the values of the service variables (they stay in Railway; names in `railway.toml` and the main README) and the web server's volume (`/data`: photo cache and daily site backups), which stays in use.

Files are zstd-compressed Postgres binary `COPY` data. `manifest.json` has the checksum of every file and of its rows.

## Download
`archive.js links` writes `download.sh`: `bash download.sh` puts everything in `~/claude/imright-db-archive`, checks it, and carries on where it stopped if run again. Its links last 7 days.

## Bring the self-hosted index back
1. Railway: add a Postgres 18 service with pgvector (what Railway's `postgres-ssl:18` image has) and a volume of at least 130 GB. Its database must be empty.
2. In a checkout of this repository, after `npm ci` (Node 22.15 or newer, `psql` 18 installed):
   ```
   export ARCHIVE_DIR=~/claude/imright-db-archive DATABASE_URL=<the new database's public URL>
   node tools/db-archive/archive.js restore
   node tools/db-archive/archive.js verify     # compares every row
   ```
3. Set on the `imright` service: `WIKI_SEARCH_PROVIDER=spans`, `EMBED_MODEL_CACHE_DIR=/data/hf-models`, `EMBED_THREADS=2`, and `DATABASE_URL` to the new database. The archive also has the site's tables as they were that day; to keep the newer ones, first copy them over (`server/data/backup.js` makes a dump of just those), or restore only the `public.wiki_*` tables: `TABLES='^public\.wiki_' node tools/db-archive/archive.js restore` works on a database that has the site's tables.
4. If more than 30 days passed since the dump, the refresher can't catch up from Wikipedia's list of recent changes: before `WIKI_REFRESH=on`, empty `wiki_refresh_state` and `wiki_refresh_queue` so it rechecks every article.

## Making one
`railway-job.js` runs `dump`, `restore`, `verify` or `links` on a temporary Railway service next to the database, and serves its log. Change a service's start command by connecting its source again: "redeploy" keeps the old one.
