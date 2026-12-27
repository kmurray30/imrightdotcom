We're live! Check us out at https://imright.com

## Setup

```bash
npm install
```

Requires `XAI_API_KEY` in env or `env.local`/`.env` in project root.

The site can optionally sit behind a password gate (`server/auth/password-gate.js`). Whether the gate is on and what the password is are controlled from `/admin` (`server/data/site-lock.js`), not an env var — they're stored in Postgres (`server/db/pool.js`, table `site_lock`), read fresh on every request so a change from `/admin` takes effect immediately, no restart needed. This is a real DB rather than a file or in-memory state specifically so it survives redeploys, not just restarts.

Set `DATABASE_URL` to point at Postgres. On Railway, add a Postgres database to the project (New -> Database -> PostgreSQL) — it injects `DATABASE_URL` into linked services automatically. In prod (`SERVE_MODE=prod`) the server refuses to start without it, so the site can never silently come back up unprotected after a deploy. For local dev, either point `DATABASE_URL` at a local/throwaway Postgres instance in `env.local`, or just leave it unset — the server still runs, the site lock just won't persist across restarts (defaults to open).

`/admin` itself is gated by a separate password: set `ADMIN_PASSWORD` in `env.local` for local dev, and as a real environment variable in Railway for prod. Unlike the site gate, the server still starts if it's unset — `/admin` just responds 503 until it's configured. Both gates use signed session cookies with a secret generated fresh per process, so restarting the server logs everyone (site visitors and admin) out; that's fine for a simple gate like this.

### Wiki search provider

`WIKI_SEARCH_PROVIDER` picks how the pipeline finds Wikipedia evidence (see `pipeline/stages/wiki_searcher/index.js`): `mediawiki` (default) hits the free, rate-limited MediaWiki Action API, fetches whole articles, filters them and pulls citations out of their wikitext; `spans` searches the cited spans of all of English Wikipedia (`wiki_citation_spans`) by meaning, and each matched span already carries the claim it supports and its citations, so no article is fetched (`pipeline/stages/wiki_searcher/providers/spans.js` → `wiki_filterer` passes it through → `pipeline/stages/ref_extractor/fromSpans.js` turns the spans into citations, which go through the same link checks). Production sets it as a variable on the Railway `imright` service (`railway.toml` lists the service's variables; Railway doesn't read variables from it).

To use `spans`, all of the following need to be in place first:

1. `WIKIMEDIA_USERNAME` and `WIKIMEDIA_PASSWORD` set wherever the build runs. That's it for auth — `lib/wikimediaAuth.js` logs in automatically with these on first use; there's no separate token-minting step required to get started. (`tools/wiki-index/scripts/wikimedia-login.js` is optional, for later: run it once to mint a `WIKIMEDIA_REFRESH_TOKEN`, set that instead, and you can drop `WIKIMEDIA_PASSWORD` so it's not sitting in an env var long-term.)
2. The citation-span index populated — run `tools/wiki-index/scripts/build-index-from-wikimedia.js` once. It downloads the Wikimedia Enterprise Snapshot chunk by chunk and, for every article, extracts the cited spans from the rendered HTML (`tools/wiki-index/spanExtractor.js`: the text between consecutive citations within a paragraph, list item or table row, together with those citations' type, URL, archive URL, title, publisher and date; uncited text is not stored), embeds each span with `Snowflake/snowflake-arctic-embed-m-v1.5` truncated to 256 dimensions (`pipeline/stages/wiki_searcher/arcticEmbeddings.js`), and writes it to `wiki_citation_spans` as it goes — so it needs a working `DATABASE_URL` throughout, and there is no separate step afterward. Cited spans that are not embedded (every citation offline: a book with no url, a short footnote, a plain-text reference; or under 6 words) go to `wiki_citation_spans_unembedded` with their text, citations and a reason, so a later change of rules never needs the snapshot again. It resumes where it left off and skips articles whose revision is already stored. It is built to run unattended for days: connection drops are retried until the database is back, any other failure is retried a few times per batch and again per chunk with growing pauses, and what still fails is set aside (listed at the end and in `failed-batches.ndjson` in the state directory; those chunks are not marked done, so a re-run redoes them) rather than ending the run. Keep `node tools/wiki-index/scripts/db-tunnel.js` running beside it: it restarts the tunnel when it dies, when its round trip stays well above its own baseline for a minute, and on a schedule (`TUNNEL_RESTART_EVERY_MIN`, default 120, 0 to disable), since a long-lived `railway connect` tunnel slows down over hours. Set `EMBED_DEVICE=webgpu` on a Mac (`cuda` on Linux x64) to embed on the GPU; `CHUNK_CONCURRENCY` (default 4) sets how many chunks are processed in parallel and `ARTICLES_PER_BATCH` (default 100) how many articles share one transaction; over the tunnel each statement is a round trip, so the batch size, not the GPU, sets the write cost per article (the Write column). The line above the progress table shows what each chunk slot is doing and the model state; the Elapsed column is active build time across all runs, persisted in the state directory. Any number of build processes can work at once, on this machine or others, GPU or CPU: give each its own state directory as the third argument and they share a chunk queue in Postgres (`wiki_build_chunks`), each taking the next chunk as a slot frees up, so faster processes do more. A process that dies has its chunks picked up by the others after a 5-minute lease (`CHUNK_LEASE_SEC`), and every table shows the same whole-build Progress, Articles, ETA, Elapsed and Art/s (from a shared progress history, `wiki_build_progress`); DL MB/s, Embed, Read, Write and Busy describe that process. Chunks half done in a sibling state dir stay reserved for that dir's worker. Wikimedia answers too many parallel downloads with 429: on one, every download in that process pauses (Retry-After, else 30 s doubling up to 10 min), and `DOWNLOAD_CONCURRENCY` (default 2) caps downloads in flight per process. Transient problems (DB reconnects, download retries, rate-limit pauses, skipped articles) show on one "Issues" line above the table; details go to `debug.log`, skipped articles to `failed-articles.ndjson`. For the build, prefer the database's public endpoint (`DATABASE_PUBLIC_URL` from the Railway Postgres service) over the `railway connect` tunnel. For a CPU worker next to GPU ones, cap its model threads with `EMBED_THREADS`. The free Enterprise tier allows 1,500 chunk downloads a month; when they run out (chunk GETs answer 429 at once, `scripts/check-wikimedia-downloads.js` shows it), switch to the full-snapshot bundle, which counts against a separate allowance of 30 a month: run `tools/wiki-index/scripts/fetch-snapshot-bundle.js` and one worker with `CHUNK_SOURCE=bundle`. The fetcher first converts raw chunk files left on disk, then streams the bundle (~150 GB, never stored; a dropped connection resumes, `BUNDLE_MAX_REQUESTS` caps the GETs; it can be stopped at any time, and a re-run continues from the start of the chunk it was on, via `wiki-bundle/resume.json`), parses every article as it arrives (at low CPU priority, so it doesn't slow the embedder) and writes only the result: one gzipped spans file per chunk with a manifest, in a permanent archive (`SPANS_ARCHIVE_DIR`, default `./wiki-spans`, roughly 15–20 MB per chunk). Each line keeps page id, revision, date modified, url and event type, for refreshing from delta snapshots later. Chunks not yet embedded are handed to the worker, which embeds them from the archive in place and resumes from its checkpoints; chunks already embedded are only archived. The archive is kept for any later re-embedding. `tools/wiki-index/scripts/sample-article-structure.js` runs the same extraction over a random sample of the snapshot and reports what it keeps and drops, with examples, before you commit to the full run. `tools/wiki-index/scripts/build-index-from-ndjson.js` is only for the narrower case of embedding an NDJSON file you already have from elsewhere. Nothing refreshes the index yet: it reflects the snapshot it was built from.

3. The search index: run `tools/wiki-index/scripts/build-span-index.js` (a one-off job; on Railway it takes about an hour) once the span table is fully loaded. It builds an IVF-PQ index held in the app's RAM (`pipeline/stages/wiki_searcher/spanIndex.js`): 2048 coarse lists, and each span stored as 32 one-byte codes of its residual plus its id, about 2.1 GB for ~59M spans. It writes it to Postgres (`wiki_span_index_meta`, `wiki_span_index_lists`), where the app loads it from at startup, then loads it back and measures it through the site's own search: recall of the exact top 10 and similarity lost at several probe counts, and the time per claim. `--measure-only` re-runs just the measurement. Searches (`pipeline/stages/wiki_searcher/spanSearch.js`) take each term's 200 best candidates from the index, re-rank them by the exact stored vectors fetched from Postgres within a 4 s budget (a candidate not fetched in time keeps its approximate score, so a slow disk never makes a run late), and scan `SPAN_SEARCH_PROBES` lists per term. `tools/wiki-index/scripts/compare-quantization.js` is the measurement behind these choices (PQ at 16 and 32 bytes, 128 and 256 dims, against exact search).
4. Checks: `tools/wiki-index/scripts/compare-providers.js` runs real claims through both providers and writes `compare-providers.html` with the citations side by side.

Only then set `WIKI_SEARCH_PROVIDER=spans`. The site embeds each search term with the arctic model and loads the index at startup (the model is cached under `EMBED_MODEL_CACHE_DIR`, on the volume in production); runs in the minute or so before the index is in memory use MediaWiki. To roll back, set it to `mediawiki`.

Production uses `hybrid` since December 2026, when the self-hosted index was archived (`tools/db-archive/README.md` brings it back; a blind comparison on 35 of the site's claims came out even, `tools/wiki-index/ab-results-2026-12.md`). `hybrid` needs neither the span index in RAM nor the span table: WikiVectors (wikivectors.com, a paid search API) finds the paragraphs, and the link store gives the links of the footnotes in them (`pipeline/stages/wiki_searcher/providers/hybrid.js`, `linkStore.js`). The link store is the span table without its vectors, compressed, in a Railway bucket; `tools/wiki-index/scripts/build-link-store.js` builds it from `wiki_citation_spans` (one-off, only reads the database). A page edited since is fetched from Wikipedia when it is needed and stored. It needs `WIKIVECTORS_API_KEY`, `LINK_STORE_ENDPOINT`, `LINK_STORE_BUCKET`, `LINK_STORE_REGION`, `LINK_STORE_ACCESS_KEY_ID` and `LINK_STORE_SECRET_ACCESS_KEY`; runs it fails for use MediaWiki. WikiVectors gives 1,000 free searches a month (an article takes about 12); once they and any prepaid credits are used up, every run is one of those.

Server logs + metrics push to Grafana Cloud (Loki + Prometheus, via OTLP) if `OTEL_EXPORTER_OTLP_ENDPOINT`/`OTEL_EXPORTER_OTLP_HEADERS` are set (Grafana Cloud → Connections → OpenTelemetry). Unset, it silently falls back to console-only. Query in Grafana Explore with `{service_name="imright"}` (logs) or the metric names below (Prometheus). `service.version` (deployed git SHA) is attached to every log/metric so a cost/retry/latency change can be correlated with a specific deploy.

### Telemetry design

Every pipeline run is one **interaction**, identified by `interaction_id` (the same value returned to the browser as `runId`), plus a persistent anonymous `visitor_id` cookie (400-day) and a sliding `session_id` cookie (30 min idle). All LLM/external-API work inside `runPipeline` attributes back to the current interaction via an `AsyncLocalStorage` context (`lib/interaction-context.js`) — no need to thread IDs through every function call. This is deliberately three layers, cheapest-first:

1. **Always-on aggregate metrics** (Prometheus, below) — low-cardinality only (`provider`, `model`, `pipeline_step`, `service`, `operation`, `status`, `traffic_class`, `tag`). Never IDs, URLs, or raw error text. Cheap forever, regardless of traffic.
2. **Per-interaction distributions** — the same cost/tokens/calls/retries/duration numbers, recorded once per completed interaction into histograms, so Grafana's `histogram_quantile` gives p50/p90/p95/p99 without needing raw data.
3. **One compact interaction-summary log per interaction** (`interaction_summary`, Loki) — the only place IDs live. No prompts, responses, or images. A richer `interaction_trace` log (per-step/per-call/per-retry timeline, plus the raw claim text) is emitted only when an interaction is sampled or turns out to be an error/anomaly — see "Detailed tracing" below. Either way it's still exactly one extra log write, never one line per call.

| Signal | Name | Fires when |
| --- | --- | --- |
| log + counter | `heartbeat` / `imright_heartbeat_total` | every 60s the server is up |
| log + counter | `page_view` / `imright_page_view_total{page="landing"\|"article"}` | landing page or an article is loaded |
| log + counter | `submit` / `imright_submit_total` | a claim is submitted (POST /api/run) |
| counter | `imright_http_requests_total{traffic_class}` | every inbound HTTP request (`page`, `api_run`, `scanner_probe`, `known_crawler`, `suspicious_api`, `blocked`) |
| counter | `imright_visitors_total{type="new"\|"returning"}` | the visitor-id cookie is read/issued |
| counter | `imright_sessions_total` | a new session-id is issued |
| counter | `imright_interaction_started_total` / `imright_interaction_completed_total{status}` | an interaction starts / finishes |
| counter | `imright_interaction_tags_total{tag}` | an anomaly tag (see below) is applied to a completed interaction |
| log + histogram | `page ready` / `imright_pipeline_time_to_ready_ms` | article page ready to view, ms since submit |
| counter + histogram | `imright_llm_calls_total{provider,model,pipeline_step,status}`, `imright_llm_latency_ms{...}` | every LLM transport attempt (including retries) |
| counter | `imright_llm_tokens_total{provider,model,pipeline_step,token_type}`, `imright_llm_cost_usd_total{...}` | a successful LLM response with usage |
| counter | `imright_retries_total{kind,pipeline_step,reason}` | any retry — `kind` is `llm_transport`, `llm_json` (unparseable model output), or `external` |
| counter + histogram | `imright_external_calls_total{service,operation,status}`, `imright_external_latency_ms{...}` | every MediaWiki/Pixabay/link-checker attempt |
| counter | `imright_external_rate_limited_total{service,operation}` | a 429 from an external dependency |
| histogram | `imright_interaction_cost_usd`, `_tokens_total`, `_llm_calls`, `_llm_retries`, `_external_calls`, `_duration_ms` | once per completed interaction — use `histogram_quantile(0.9, ...)` etc. for p50/p90/p95/p99 |
| counter | `imright_image_cache_lookups_total{tier="embedding"\|"search"\|"metadata"\|"file",result="hit"\|"miss"}` | every Pixabay image-cache lookup (`lib/image-cache.js`), at each of its four stages |
| histogram | `imright_image_cache_embedding_similarity{rank="1"\|"2"\|"3"}`, `imright_image_cache_embedding_latency_ms{kind="query"\|"image"}` | cosine similarity of the top 3 embedding-index candidates on every search; CLIP embedding latency (query = search-time text, blocking; image = new-image embedding, deferred until after page-ready) |
| gauge | `imright_image_cache_search_cache_queries`, `_search_cache_distinct_images`, `_metadata_images`, `_downloaded_images`, `_downloaded_bytes`, `_db_file_bytes`, `_embedded_images` | cache size, sampled once per metrics export tick (stage 1 query/distinct-image counts, stage 2 metadata rows/downloaded images+bytes, SQLite file size, stage 0 embedded-image count) |

### Interaction summary (Loki)

One `interaction_summary` log per interaction: `interaction_id`, `visitor_id`, `session_id`, `traffic_class`, `success`, `duration_ms`, `llm_calls`/`llm_failures`/`llm_retries`, `input_tokens`/`output_tokens`/`total_tokens`, `cost_usd`, `by_stage` (per pipeline-step tokens/cost/time), `external` (per-service calls/failures/retries/rate-limited/timeouts), `claim_length`, and `tags`. Query it in Grafana Explore/LogQL — e.g. `{service_name="imright"} | json | cost_usd > 0.05` for expensive runs, or export a week's records to compute "% of spend from the top 5% of interactions" (a rank-based question Prometheus histograms can't answer directly).

Anomaly `tags` (thresholds in `config/telemetry_thresholds.json`, tunable without a deploy): `failed`, `high_cost`, `high_token`, `excessive_llm_calls`, `retry_heavy`, `large_input`, `large_output`, `rate_limited`, `mediawiki_rate_limited`, `image_search_rate_limited`, `suspected_abuse`, `duplicate_request`. An interaction can carry several.

### Detailed tracing

Config also holds `verbosityTiers`: the probability that an otherwise-normal interaction gets a full `interaction_trace` log (per pipeline-step and per-external-call/retry timeline, plus the raw claim text), tapered automatically by recent traffic volume — 100% under ~20 interactions/hour, down to 1% once traffic is heavy, with no restart needed to change tiers. Independent of that sample, **every** error or anomaly-tagged interaction is always traced, decided after the fact from what already accumulated during the run — nothing needed to be predicted in advance. Manual overrides (env vars, read fresh each request): `TRACE_ALL=1` (trace everything, for a short debugging window), `TRACE_VISITOR_ID=<uuid>` (always trace one visitor), `TRACE_SAMPLE_RATE=<0..1>` (override the tapered rate directly).

### Traffic classification & abuse heuristics

`server/auth/identity.js` classifies every request by path/UA pattern before auth even runs (so scanner noise never occupies the auth code path) and flags `/api/run` requests as `suspicious_api` when a visitor/IP exceeds the request-rate thresholds in `config/telemetry_thresholds.json`, or tags `duplicate_request` for a repeated identical claim from the same visitor within a short window. This is **visibility, not enforcement** — suspicious requests are still served, just tagged, so real telemetry-derived limits can be added deliberately later rather than accidentally blocking real users now. These counters are approximate/per-process by design (this app runs as a single Railway instance; if it's ever scaled to multiple replicas, each taper/rate-check independently — self-correcting, never explosive, without needing shared state like Redis).

### Cost accounting

Every outbound XAI/MediaWiki/Pixabay call goes through a shared wrapper (`lib/grok.js`'s `callGrok`, `lib/external-api.js`'s `callExternalApi`) that counts the attempt, classifies the outcome, and retries transient failures (timeout/429/5xx) with backoff — so "how many calls did our app make" and "how many times did we retry" are always accurate, and comparable against a provider's own dashboard to catch usage happening outside this app's expected flow.

### Dashboards

Five importable Grafana dashboards (Product & Traffic, Cost & LLM, Pipeline & External APIs, Weird Traffic & Anomalies, Pixabay Image Cache) plus the bookmarked investigative log queries live in `tools/grafana-dashboards/` — see that directory's README for import steps and a couple of things worth verifying against your live Grafana Cloud instance before trusting the panels.

The image cache's embedding-search behavior is tunable via env vars, no redeploy needed for the values themselves (though a code change is needed to point Grafana panels at a new number): `IMAGE_CACHE_SIMILARITY_THRESHOLD` (default `0.28`, unverified placeholder — see `lib/embeddings.js`) is the cosine-similarity cutoff for reusing a locally-embedded image instead of asking Pixabay; `IMAGE_CACHE_SIZE_WARNING_BYTES` (default 2GB) is when a `warn`-level log fires for total downloaded-image bytes, checked at most once per 6h maintenance sweep.

## Run the site (landing page + pipeline)

```bash
npm run dev
# then open http://127.0.0.1:3758
```

Serves the workspace-root `index.html` landing page, accepts claims via `POST /api/run`, and streams per-stage progress over SSE (`GET /api/stream/:runId`). It drives the same `runPipeline` the CLI uses (see `pipeline/index.js`), so there is no pipeline logic duplication. When the tabloid HTML is ready (after stage 6) the browser redirects to `/tabloid_generator/output/<slug>.html`; stage 7 (counterarguments) finishes in the background and shows up on the article as RealityCheck antivirus alerts (`client/src/components/antivirus/`).

### Skins (reskin preview)

The React client has alternative looks you can switch between live: Classic (the default), Tabloid, Broadsheet, Pop, Midnight, Case File, Terminal, Outrun, Swiss, Zine, Sprinkles, Peer Review, Gilded, Notebook and Dial-Up, plus hybrids of favorites: Red String, BBS, Arcade, Gel Pen and Infomercial. Each one is a CSS file in `client/src/skins/`, scoped under `<html data-skin="…">`, plus fonts it loads only when it's on (`client/src/skins/skins.js`). Visitors always get Classic. The nav menu has a "Skins" item that opens `/skins`: live previews of every skin side by side (home or an article, desktop or phone), each with a button to switch to it. That menu item shows only for admins, or in a browser that has opened the site with `?skins` or `?skin=<id>` in the URL; the choice is saved in that browser only. For non-admins, "Exit preview" on `/skins` returns that browser to Classic and removes the menu item again.

### Serve modes

- `npm run dev` — `local`: this machine only (`127.0.0.1`)
- `npm run dev:lan` — `lan`: reachable on your LAN (phones, other laptops)
- `npm run start:prod` — `prod`: extend `MODE_DEFAULTS` in `server/config.js` as prod behavior is added

Override without new scripts: `SERVE_MODE=<mode>`, `SERVE_HOST=<ip>`, or `PORT=<port>` inline, or stick any of them in `env.local`.

## Pipeline (run all at once from the CLI)

```bash
npm run cli -- "<claim>"
# or: node cli/cli.js "<claim>"
# or: echo "<claim>" | node cli/cli.js
```

## Other scripts

- `npm run start` — run the server with no mode set (falls back to `local`); use `npm run start:prod` for prod mode
- `npm run debug -- <slug>` — regenerate a pipeline debug page
- `npm run serve-output -- [port]` — static file server for previously-generated tabloid output

## Layout

```
server/     the web server: index.js (boot and wiring), config.js, routes/, auth/,
            data/ (the Postgres-backed modules), db/ (pool, Drizzle schema, migrations),
            pages/ (the password-gate and admin HTML)
pipeline/   runPipeline (index.js) and its stages/, in run order: conspirator, wiki_searcher,
            wiki_filterer, ref_extractor, tabloid_generator (article, then images), counterarguer;
            debug-view/ (the pipeline debug page) and workshop/
lib/        shared helpers: the Grok client and pricing, the link checker, the image cache,
            telemetry, env loading
cli/        command-line tools: cli.js (a whole run), generate-debug.js, grant-admin.js,
            serve-output.js
tools/      offline work: wiki-index/ (building the Wikipedia span index),
            grafana-dashboards/, misc/
client/     the React site
```

Each stage can also be run on its own (the script in its folder) or imported; CLI runs save their
outputs inside the stage's folder. The server never writes them: a run keeps everything in memory.
