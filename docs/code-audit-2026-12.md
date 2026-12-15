# Code audit, December 2026

A read-only review of the whole repo: the server (`imright/`, `utils/`), the
pipeline stages (`conspirator/` … `counterarguer/`), and the React client.
Every finding below was checked against the code; line numbers are as of
commit `a959a78`. Items are marked:

- **safe**: nothing a user or admin sees changes;
- **needs approval**: changes behavior, so the owner decides first.

Effort: S (under an hour), M (a few hours), L (a day or more).

## 1. Security: fix first (needs approval)

1. **The whole project folder is served as public files.**
   `express.static(PROJECT_ROOT)` (`imright/scripts/serve-site.js:968`)
   serves the server source, `package.json`, `node_modules`, the system
   prompts, and everything each run writes to disk:
   - `/imright/debug/<slug>.html`, the admin-only debug page, which skips the
     `requireAdmin` check on `/api/articles/:id/debug`. Article slugs are
     public (they're in every article's data and image URLs).
   - The raw LLM inputs and outputs, and run stats, for every run since the
     last deploy.
   - In `lan` mode it also serves `env.local`. That name has no leading dot,
     so Express's dot-file filter doesn't hide it.

   Fix: replace the mount with explicit routes for the two files the site
   still needs, `/config/placeholder_animation_speed.txt` and `/ads.txt`.
   Any other old raw URL would then 404. S.
2. **Admin-login lockout can be bypassed.** Lockouts key on the first
   `X-Forwarded-For` entry (`imright/scripts/auth.js:117`), which the client
   controls when the proxy appends to that header. So `ADMIN_PASSWORD`
   guesses are effectively unlimited. Fix: Express's `trust proxy` setting,
   or the last hop. S.
3. Lesser:
   - The site lock fails open if the database errors
     (`site-lock.js:51–54`).
   - The site password hash is unsalted SHA-256.

## 2. Easy wins that change nothing for users (safe)

| # | What | Where | Gain | Effort |
|---|---|---|---|---|
| 1 | Run Bunky's per-section LLM calls in parallel, keeping their order | `counterarguer/index.js:42–67` | Step 7 drops from N calls in a row to about one call's time: seconds per run. Watch for xAI 429s. | S |
| 2 | Load once at startup: `grok-pricing.json` (re-read on every LLM call, `utils/grok.js:227`), the conspirator prompt, `config.yaml`, the login/admin page configs | utils, stages, serve-site | Removes ~15+ sync file reads per run | S |
| 3 | Don't run session, site-lock and `last_seen_at` queries for static files: cache the site lock in memory and clear it on write, skip `resolveUser` for non-API paths | `serve-site.js:836–918`, `auth-accounts.js:102` | About 3 DB queries less per JS, CSS or image request | S |
| 4 | Cache headers: hashed `/assets/*` immutable for a year, `index.html` no-cache, 404 for missing assets | `serve-site.js:958, 976` | Repeat visits load instantly. Fixes a possible blank page after a deploy, when a stale `index.html` asks for deleted assets and gets `index.html` back. | S |
| 5 | Load only the active skin's CSS instead of all ~20 | `client/src/main.jsx:6–26`, `skinState.js` | CSS on first load goes from ~65 KB gzip to ~10 KB for most visitors. The early skin script must add the `<link>`, and `skin-ui.css` must keep loading last (cascade order). | M |
| 6 | List endpoints return only headline, slug and hero image, not the whole article | `articles.js:108, 525, 546, 578` | Much smaller Discover, History and Profile responses | M |
| 7 | Build the debug data in memory (the stages' `onRawCapture` hooks already exist) instead of writing ~13 files per run and reading them back | `imright/index.js:419–428`, `generate-debug.js:1435` | Takes sync disk I/O off every run and stops unbounded disk growth between deploys. Also closes most of security item 1. | M |
| 8 | Only poll for Bunky on new articles; old ones without counterarguments poll 90 times | `ArticleBody.jsx:21–46` | Saves pointless requests | S |
| 9 | One `runStage()` helper for the cost and time tracking copied 6 times in `runPipeline` (the Workshop already has `trackStage`) | `imright/index.js:86–240` | About 150 fewer lines | S |
| 10 | Workshop: `/defaults` loads the whole debug record for a yes/no, and the source-article field refetches on every keystroke | `routes/workshop.js`, `WorkshopPage.jsx` | Less load | S |

## 3. Dead code to delete (safe; confirmed by searching for every use)

- `og_site/`: an old standalone prototype, referenced nowhere, and publicly
  served by the mount above.
- Root `index.html` (35 KB): only served if `client/dist` is missing. Note:
  **it has the AdSense script and the React app doesn't.** Was dropping ads
  intentional?
- Nested `package.json` and lockfiles in 9 stage folders: the root one
  covers everything.
- `pgvector`: in `package.json` but never imported.
- `run-stats/` (committed samples in a gitignored folder) and
  `scripts/generate-debug.js` (duplicates `npm run debug`).
- Code for the dropped `wiki_paragraph_embeddings` table:
  - most of `wiki_searcher/embeddingIndex.js`;
  - `refresh-daily.js`, `compare-embedding-models.js`,
    `benchmark-embed-device.js`;
  - `utils/wikimediaOnDemand.js`;
  - the table's `.sql` file.
- `wiki_searcher/scripts/create-ann-index.js` and its ~3 GB
  `wiki_citation_spans_ann` index in Postgres. Nothing has read them since
  the in-RAM index went live.
- `imright/index.js:74–76`: deletes a "stale" file that can never exist,
  since slugs get a random suffix.
- `misc_scripts/`: one-off probes; `extract-cite-types.js` is already broken.
- `client/README.md` (Vite template) and `.surface-card` in `index.css`.

## 4. Bugs found (fixes are small; some need approval)

- `tabloid_generator/generate.js` crashes: it passes an object to
  `writeFileSync` (`:87–92`).
- `npm run cli -- --regenerate` can't find new runs: it slugifies the claim
  (`cli.js:91`), but runs are saved under slug plus a random suffix.
- `env.local` values for `IMAGE_CACHE_DIR` and others are ignored locally:
  `loadEnv()` runs after the imports that read them (`serve-site.js:87`).
  Production isn't affected.
- Concurrent Workshop runs corrupt each other's cost numbers: they share one
  token counter, and `trackStage` resets it. A deploy also leaves running
  Workshop runs stuck at "running".
- `generate-debug`'s `parseConspiratorOutput` always returns null, because
  the raw output starts with `=== ANGLES ===`.
- Client:
  - Discover can show the wrong tab's list after a fast tab switch (no
    request cancellation).
  - Bookmarks says "No folders yet" while loading.
  - Profile keeps the previous user's page when the username changes.
- `npm run test:unit` skips the conspirator, ref_extractor and utils tests.
  The conspirator test checks a copy of the function, not the real one.

## 5. Reorganization

Worth doing, in steps; folder moves are the least of it. The real problems:

- **The pipeline uses the disk as a message bus.** Each stage writes files
  by slug, and the run reads them back at the end. That's item 7 above, and
  it should go first, because moving folders while 37 hardcoded stage paths
  exist is painful.
- **Three files mix many jobs:**
  - `serve-site.js` (1,060 lines, eight concerns: config, HTML templates,
    password gates, placeholders, run manager and SSE, link status, app
    wiring, boot);
  - `tabloid_generator/index.js` (1,022 lines, of which ~55 are the LLM
    stage; ~560 are a legacy HTML template the React app replaced);
  - `generate-debug.js` (1,496 lines, mostly one function).
- **Runtime and offline code are tangled in `wiki_searcher`.** About 1.2k
  lines of runtime code sit next to 2.8k lines of index-build modules and 6k
  lines of scripts. `spanSearch.js` imports the 893-line build module just
  for a table-name constant.
- **Layering runs backwards.** `utils/` imports server telemetry from
  `imright/scripts/`, and telemetry dynamically imports `utils/` back.
- **Two database styles:**
  - three modules use raw `pg` with runtime `CREATE TABLE`;
  - everything else uses Drizzle and migrations.

Proposed layout:

```
server/     index.js (boot), app.js, config.js, pages/, middleware/, routes/,
            runs/run-manager.js, data/ (db, schema, migrations, articles split by concern)
pipeline/   run-pipeline.js, run-stage.js, debug-view/, workshop/
            stages/ angles, wiki-search (runtime only), wiki-filter, citations, article, counterarguments
lib/        llm/ (grok, pricing, parse-json), http/, telemetry/, env.js
cli/        cli.js, generate-debug.js, grant-admin.js, serve-output.js
tools/      wiki-index/ (the offline span build + its scripts), kept misc scripts
client/     as is, plus hooks/ (useApi, …) and components/ui/Modal.jsx
```

Suggested order (each step ships on its own and keeps the site working):

1. Security fixes.
2. Section 2's small items.
3. In-memory debug data, disk writes CLI-only.
4. Split `serve-site.js` and `tabloid_generator/index.js`, and move
   telemetry into `lib/`.
5. Delete the dead code.
6. Move folders.

The client needs no reorganization, only a shared `useApi` hook,
`<AdminRoute>` and `<Modal>`.

## 6. Ideas that change behavior (needs approval)

- **Citation-step speed.** Live runs spend ~10 s waiting for link checks,
  because one slow link holds up the stage (10 s timeout, all ~60 URLs
  checked at once). Options:
  - lower the timeout to ~5–6 s (the slowest valid link in a sample took
    5.7 s);
  - a soft deadline that treats still-pending links as timed out;
  - reuse recent results across runs (`backup_links` already stores them);
  - retry HEAD-blocked sites (403/405) with GET: more citations kept, at
    some extra time.
- **Run Bunky alongside image fetching** (step 7 with step 6). Same content;
  the progress messages arrive in a different order.
- **Link healing is dead in production.** `/api/link-status` and
  `backup_links` are only used by the legacy static HTML. Either wire them
  into React or stop writing to the table on every run.
- **Two admin systems:** the `ADMIN_PASSWORD` cookie for `/admin`, and
  accounts with `isAdmin` for the Workshop, debug and feedback. They could be
  merged.
- **One embeddings library.** Both `@xenova/transformers` and
  `@huggingface/transformers` are installed, which means two copies of
  onnxruntime (~380 MB). Porting the image matcher may shift stored image
  embeddings slightly.
- **Small product gaps:**
  - Follow buttons on profiles always start as "Follow".
  - History and Profile stop at 30 articles with no "Load more".
  - The Bookmarks page lists folders but not the articles in them.
  - Leaving the page mid-run still jumps you to the article when it's ready.
  - The round-2 citation retry is configured off (`min_refs_per_term: 0`),
    so the spans provider's fallback citations never get used.
- **Tests:** the e2e suite doesn't build the client first and only runs
  with this sandbox's browser path; there's no CI.
