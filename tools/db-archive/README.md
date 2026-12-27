# Database archive

A complete copy of the production database as files, and the way back. Made so the self-hosted Wikipedia index (about 110 GB in Postgres and 4 GB of RAM) can be switched off and brought back later.

**In the archive:** every table with all its rows (the site's own and the `wiki_*` ones), indexes, constraints, sequences, extension versions and server settings, the query embedding model (`extras/hf-models.tar`) and the code with its history (`extras/imrightdotcom.bundle`). **Not in it:** the values of the service variables (they stay in Railway; names in `railway.toml` and the main README) and the web server's volume (`/data`: photo cache and daily site backups), which stays in use.

Files are zstd-compressed Postgres binary `COPY` data. `manifest.json` has the checksum of every file and of its rows.

## Download
`archive.js links` writes `download.sh`: `bash download.sh` puts everything in `~/claude/imright-db-archive`, checks it, and carries on where it stopped if run again. Its links last 7 days.

## Bring the self-hosted index back
Tested on 2026-12-27 by restoring everything into an empty database: all 86,801,044 rows in 38 tables came back identical. It took 2 h 40 min (1 h for the rows, 1 h 40 min for the indexes), plus 45 min to compare every row.

**From the `db-archive` bucket, on Railway (easiest):** nothing goes through your own computer, and the site keeps its database and newer articles.
1. Make sure the Postgres volume can hold 130 GB, and that the plan has room for it and for 4 GB more RAM on `imright`.
2. Add a temporary service with the image `node:24` and a public domain on port 8080, and connect its source again after setting these, because "redeploy" keeps the old ones:
   - Variables: `JOB=restore,verify`, `TABLES=^public\.wiki_`, `DATABASE_URL=${{Postgres.DATABASE_URL}}`, `ARCHIVE_ENDPOINT`, `ARCHIVE_REGION`, `ARCHIVE_BUCKET`, `ARCHIVE_ACCESS_KEY_ID` and `ARCHIVE_SECRET_ACCESS_KEY` (references to the bucket's), `PORT=8080`, and `TOKEN` with a long random value.
   - Start command (`apt.postgresql.org.sh` is from the package `postgresql-common`): install `postgresql-client-18`, unpack this repository in `/app`, `npm ci --omit=dev`, then `node tools/db-archive/railway-job.js`.
3. Follow `https://<its domain>/log?token=<TOKEN>` until the first line says `done`. Then do "Switch the site over" and delete the temporary service.

**From files on a computer:** in a checkout of this repository, after `npm ci` (Node 22.15 or newer, `psql` 18 installed):
```
export ARCHIVE_DIR=~/claude/imright-db-archive DATABASE_URL=<the database's public URL>
TABLES='^public\.wiki_' node tools/db-archive/archive.js restore   # into the site's database
TABLES='^public\.wiki_' node tools/db-archive/archive.js verify    # compares every row
```
Without `TABLES` it restores everything, the site's own tables as they were on the day of the dump included; the database must then be empty (Postgres 18 with pgvector, as in Railway's `postgres-ssl:18` image).

**Switch the site over:** set `WIKI_SEARCH_PROVIDER=spans`, `EMBED_MODEL_CACHE_DIR=/data/hf-models` and `EMBED_THREADS=2` on `imright`. If more than 30 days passed since the dump, the refresher can't catch up from Wikipedia's list of recent changes: before `WIKI_REFRESH=on`, empty `wiki_refresh_state` and `wiki_refresh_queue` so it rechecks every article.

## Take it off again
`node tools/db-archive/drop-index.js` lists the `wiki_*` tables on `DATABASE_URL`; with `DROP=yes` it drops them and nothing else.

## Making one
`railway-job.js` runs `dump`, `restore`, `verify` or `links` on a temporary Railway service next to the database, and serves its log. Change a service's start command by connecting its source again: "redeploy" keeps the old one.
