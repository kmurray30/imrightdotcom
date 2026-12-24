#!/usr/bin/env node
/**
 * imright's web server (Express): the React app in client/dist, the article images, and the API.
 *
 * Request order: identity and traffic counting for every request; the password gate's own routes
 * and /admin (routes/site-gate.js); the gate itself; then the API routers (runs, account, social,
 * workshop) and the static files. Settings come from server/config.js.
 *
 * Usage: node server/index.js [port]
 * Default port: 3758 (kept distinct from the CLI's 3757 so the CLI's port-kill
 * in cli/cli.js does not terminate this server).
 */

import fs from 'fs';
import { backfillCounterarguments, canBackfillCounterarguments, stopCounterargumentBackfill } from './data/counterargument-backfill.js';
import { backfillHeadlines, canBackfillHeadlines, stopHeadlineBackfill } from './data/headline-backfill.js';
import { backfillImages, canBackfillImages, redoHeroes, replaceWeakHeroes, stopImageBackfill } from './data/image-backfill.js';
import path from 'path';
import express from 'express';
import compression from 'compression';
import { PROJECT_ROOT, CLIENT_DIST, SERVE_MODE, IS_SECURE, PORT, SERVE_HOST } from './config.js';
import { parseCookies } from './auth/password-gate.js';
import {
  startObservability,
  shutdownObservability,
  recordTrafficRequest,
  recordVisitor,
  recordSessionStart,
} from '../lib/observability.js';
import { resolveIdentity, classifyTraffic } from './auth/identity.js';
import { getArticleImagesRoot } from '../lib/image-cache.js';
import { resolveUser, sweepExpiredSessions } from './auth/accounts.js';
import { siteGateRouter, requireSiteSession, isAdminAuthenticated } from './routes/site-gate.js';
import { noteAdminDevice } from './data/repeat-visitors.js';
import { runsRouter, pipelineRunsInFlight } from './routes/runs.js';
import { accountRouter } from './routes/account.js';
import { socialRouter } from './routes/social.js';
import { workshopRouter } from './routes/workshop.js';
import { failInterruptedRuns as failInterruptedWorkshopRuns } from './data/workshop.js';
import { recordPromptVersions, backfillPromptVersions } from './data/prompt-versions.js';
import { backfillListings, rerunCostEstimate } from './data/listing.js';
import { canRerun, finishCutOffArticles, resumeRegenerations, rerunListedArticles, rerunsInFlight, stopReruns } from './data/rerun.js';
import { startBackups } from './data/backup.js';
import { currentSystemPrompts } from '../pipeline/workshop/prompts.js';
import { workshopRunsInFlight } from '../pipeline/workshop/run-workshop.js';
import { HttpError } from './http-error.js';
import { serveCard, servePage } from './link-preview.js';
import { readAppVersion } from './app-version.js';
import { runMigrations } from './db/migrate.js';
import { warmUp as warmUpSpanSearchModel } from '../pipeline/stages/wiki_searcher/arcticEmbeddings.js';
import { startLoadingSpanIndex } from '../pipeline/stages/wiki_searcher/spanIndex.js';

startObservability();

const app = express();
app.disable('x-powered-by');
// Small JSON bodies everywhere, except an article page's list of its citation links.
app.use('/api/link-status', express.json({ limit: '100kb' }));
app.use(express.json({ limit: '10kb' }));

// Identity + traffic classification happen for every request, before
// auth/routing, so scanner noise and unauthenticated probes are counted too.
app.use(async (request, response, next) => {
  const urlPath = request.path;
  const cookies = parseCookies(request.headers.cookie);
  const { visitorId, sessionId, isNewVisitor, isNewSession } = resolveIdentity(request, response, cookies, {
    secure: IS_SECURE,
  });
  recordVisitor(isNewVisitor);
  if (isNewSession) recordSessionStart();
  const trafficClassBase = classifyTraffic({
    method: request.method,
    urlPath,
    userAgent: request.headers['user-agent'],
    hasVisitorCookie: !isNewVisitor,
  });
  recordTrafficRequest(trafficClassBase);
  request.identity = { visitorId, sessionId, trafficClassBase };

  // Real-account / guest identity (see auth/accounts.js) — read-only here,
  // never provisions a row (see that module's docstring for why). Only the API
  // uses it, so static files and page loads skip its database queries.
  if (urlPath.startsWith('/api/')) {
    await resolveUser(request, response);
    if (request.user?.isAdmin || isAdminAuthenticated(request)) await noteAdminDevice(request);
  } else {
    request.user = null;
  }
  next();
});

// For Railway's deploy health check (railway.toml's healthcheckPath): a new
// deployment only gets traffic once this answers, so nobody is sent to a
// server that isn't listening yet. Before the site gate: it needs no session.
app.get('/healthz', (request, response) => {
  response.type('text/plain').send(isShuttingDown ? 'draining' : 'ok');
});

// Login/logout and /admin must be reachable without a session; everything after the gate is gated.
app.use(siteGateRouter);
app.use(requireSiteSession);

// Every API response says which build of the site is live, so an open tab running an older one
// reloads itself on its next page change (server/app-version.js).
const APP_VERSION = readAppVersion(CLIENT_DIST);
app.use('/api', (request, response, next) => {
  if (APP_VERSION) response.set('X-App-Version', APP_VERSION);
  next();
});
app.get('/api/version', (request, response) => {
  response.set('Cache-Control', 'no-store').json({ version: APP_VERSION });
});

app.use('/api', runsRouter);
app.use('/api/account', accountRouter);
app.use('/api', socialRouter);
app.use('/api/workshop', workshopRouter);

// Stable URL namespace for an article's permanent images, decoupled from
// where getArticleImagesRoot() actually points (a project-relative dev path,
// or a sibling of the mounted volume in prod) — see the plan's image
// durability fix. article_data.slug + the filenames in article_data.images
// are what the frontend combines into these URLs.
app.use(
  '/article-images',
  express.static(getArticleImagesRoot(), {
    cacheControl: false,
    setHeaders: (res) => res.set('Cache-Control', 'no-cache'),
  })
);

// The only files outside the React build that are still served. Nothing else in the project folder
// is public: it used to be mounted whole, which exposed the server source, the system prompts and
// every run's raw debug output.
const PUBLIC_PROJECT_FILES = ['/ads.txt', '/config/placeholder_animation_speed.txt'];
for (const urlPath of PUBLIC_PROJECT_FILES) {
  app.get(urlPath, (req, res) => {
    res.set('Cache-Control', 'no-cache');
    res.sendFile(path.join(PROJECT_ROOT, urlPath));
  });
}

if (fs.existsSync(path.join(CLIENT_DIST, 'index.html'))) {
  // The React SPA. Vite puts a content hash in every /assets/* name, so those never change and
  // browsers may keep them for a year; a missing one is a 404, not index.html (a stale page asking
  // for an asset a deploy removed must not get HTML back as its script). Everything else, above all
  // index.html, is revalidated on every load so a deploy shows up at once.
  // Gzipped (the app's script is ~350 KB, ~110 KB gzipped). Only the site's files: the API is
  // registered above this, and its live progress streams must never be held back by compression.
  app.use(compression({ filter: (req, res) => !req.path.startsWith('/api/') && compression.filter(req, res) }));
  app.use(
    '/assets',
    express.static(path.join(CLIENT_DIST, 'assets'), { immutable: true, maxAge: '1y', fallthrough: true }),
    (req, res) => res.status(404).type('text/plain').send('Not Found')
  );
  app.use(express.static(CLIENT_DIST, { index: false, cacheControl: false, setHeaders: (res) => res.set('Cache-Control', 'no-cache') }));
  // index.html for any other GET, so React Router's client-side routes work on a direct load or refresh.
  app.get('/a/:id/card.jpg', serveCard);
  app.get('/{*splat}', servePage(path.join(CLIENT_DIST, 'index.html')));
} else {
  console.error('[serve-site] client/dist is missing: run `npm --prefix client run build`.');
  app.get('/', (req, res) => {
    res.status(503).type('text/plain').send('The site is not built yet: run `npm --prefix client run build`.');
  });
}

app.use((request, response) => {
  response.status(404).type('text/plain').send('Not Found');
});

// Central error handler: HttpError -> its status/code; a JSON parse error
// from express.json() -> 400 invalid_json (matching the old hand-rolled
// readJsonBody's behavior); anything else -> 500, logged.
app.use((error, request, response, next) => {
  if (response.headersSent) {
    next(error);
    return;
  }
  if (error instanceof HttpError) {
    response.status(error.status).json({ error: error.code });
    return;
  }
  if (error?.type === 'entity.parse.failed' || error?.type === 'entity.too.large' || error instanceof SyntaxError) {
    // Matches the old hand-rolled readJsonBody's behavior: any malformed or
    // oversized body just comes back as 400 invalid_json, not a 413.
    response.status(400).json({ error: 'invalid_json' });
    return;
  }
  console.error('[serve-site] unhandled error:', error);
  response.status(500).json({ error: 'internal_error' });
});

await runMigrations();
await sweepExpiredSessions();
await failInterruptedWorkshopRuns().catch((error) =>
  console.error('[serve-site] could not mark interrupted workshop runs:', error?.message ?? error)
);
// The prompt history (Workshop): the prompts this deploy runs with get a version before any article uses them.
await recordPromptVersions(currentSystemPrompts()).catch((error) =>
  console.error('[serve-site] could not record the prompt versions:', error?.message ?? error)
);

let wikiRefresh = null; // the refresher module, once started
const server = app.listen(PORT, SERVE_HOST, () => {
  const url = `http://127.0.0.1:${PORT}`;
  process.stdout.write(`${url}\n`);
  const reachability = SERVE_HOST === '0.0.0.0' ? 'reachable on the local network' : 'local machine only';
  console.error(`[serve-site] mode=${SERVE_MODE} listening on ${SERVE_HOST}:${PORT} (${reachability}); open ${url}`);
  // The prompts older articles were made with, added to the prompt history in small batches.
  backfillPromptVersions().catch((error) =>
    console.error('[serve-site] prompt history backfill failed (resumes at the next start):', error?.message ?? error)
  );
  // Span search embeds each query and searches an index held in RAM: load both now, not on the first run
  // (runs before the index is in fall back to MediaWiki, see pipeline/stages/wiki_searcher/index.js).
  const spanSearchReady =
    process.env.WIKI_SEARCH_PROVIDER === 'spans'
      ? Promise.all([
          warmUpSpanSearchModel().catch((error) => {
            console.error(`[serve-site] span search model failed to load: ${error.message}`);
            throw error;
          }),
          startLoadingSpanIndex(),
        ])
      : null;
  spanSearchReady?.catch(() => {}); // handled below, once the listing pass is done
  // A daily copy of the site's own data on the volume, read back to check it (server/data/backup.js).
  if (SERVE_MODE === 'prod') setTimeout(startBackups, 30_000).unref();
  // Keeps the span index current with Wikipedia's edits (server/wiki-refresh/refresher.js).
  if (process.env.WIKI_SEARCH_PROVIDER === 'spans' && process.env.WIKI_REFRESH === 'on') {
    wikiRefresh = import('./wiki-refresh/refresher.js').then((refresher) => {
      refresher.startWikiRefresh();
      return refresher;
    });
  }
  // The editor's verdict on articles that have none yet (server/data/listing.js), then what
  // re-running the listed ones would cost. Then, once span search is up, the listed articles are
  // re-run with today's pipeline (server/data/rerun.js; it resumes at each start until all are done).
  backfillListings()
    .then(() => rerunCostEstimate())
    .then((estimate) => console.log('[listing] re-run estimate:', JSON.stringify(estimate)))
    .catch((error) => console.error('[serve-site] listing pass failed (resumes at the next start):', error?.message ?? error))
    .then(() => spanSearchReady && spanSearchReady.then(() => rerunListedArticles()))
    .catch((error) => console.error('[rerun] stopped (resumes at the next start):', error?.message ?? error));
  // Admin regenerations a restart cut off start again (server/data/rerun.js). Not at once: the
  // old server may still be finishing one during its shutdown drain (railway.toml's
  // drainingSeconds, 240 s), and it shouldn't run twice.
  // RealityCheck alerts for older articles that have none, or came before alerts said what kind of
  // error they caught (server/data/counterargument-backfill.js). After the old server's drain, like below.
  setTimeout(() => {
    if (!canBackfillCounterarguments()) return;
    backfillCounterarguments().catch((error) =>
      console.error('[alerts] backfill stopped (resumes at the next start):', error?.message ?? error)
    );
  }, RESUME_REGENERATIONS_AFTER_MS).unref();
  // Clickbait headlines for the listed public articles written before the headline writer
  // (server/data/headline-backfill.js). After the old server's drain, like the rest.
  setTimeout(() => {
    if (!canBackfillHeadlines()) return;
    backfillHeadlines().catch((error) =>
      console.error('[headlines] backfill stopped (resumes at the next start):', error?.message ?? error)
    );
  }, RESUME_REGENERATIONS_AFTER_MS).unref();
  // Photos for articles whose run found none (server/data/image-backfill.js). After the old
  // server's drain, like the rest.
  setTimeout(() => {
    if (!canBackfillImages()) return;
    backfillImages().then(() => replaceWeakHeroes()).then(() => redoHeroes()).catch((error) =>
      console.error('[images] backfill stopped (resumes at the next start):', error?.message ?? error)
    );
  }, RESUME_REGENERATIONS_AFTER_MS).unref();
  setTimeout(() => {
    if (!canRerun()) return;
    Promise.resolve(spanSearchReady)
      .catch(() => {})
      .then(() => finishCutOffArticles())
      .then(() => resumeRegenerations())
      .catch((error) => console.error('[regenerate] could not resume:', error?.message ?? error));
  }, RESUME_REGENERATIONS_AFTER_MS).unref();
});

// Paired with railway.toml's drainingSeconds and startCommand (invoking node
// directly, not through `npm start`, so this handler actually runs at all —
// see the comments there). Stops accepting new connections immediately, but
// lets any pipeline run already in flight finish rather than orphaning it
// mid-run — that's what silently "hangs" the client (its EventSource just
// gets 404s from the new container's empty activeRuns and can't recover).
// Bounded so this can never itself become the reason SIGKILL arrives before
// exit: this must finish comfortably inside drainingSeconds.
const GRACEFUL_SHUTDOWN_MAX_WAIT_MS = 200 * 1000;
// Longer than the old server's drain (railway.toml's drainingSeconds, 240 s).
const RESUME_REGENERATIONS_AFTER_MS = 260 * 1000;
let isShuttingDown = false;
/** How long a stopping server keeps taking new requests (production only). */
const CLOSE_AFTER_MS = 10 * 1000;

async function gracefulShutdown(signal) {
  if (isShuttingDown) return;
  isShuttingDown = true;

  stopReruns();
  stopCounterargumentBackfill();
  stopHeadlineBackfill();
  stopImageBackfill();
  const runsInFlight = () => pipelineRunsInFlight() + workshopRunsInFlight() + rerunsInFlight();
  console.error(`[serve-site] ${signal} received; draining ${runsInFlight()} in-flight run(s)...`);
  // In production, keep answering for a few seconds first: requests already
  // on their way here while Railway's proxy switches to the new deployment
  // still get an answer instead of a refused connection ("Load failed").
  if (SERVE_MODE === 'prod') await new Promise((resolve) => setTimeout(resolve, CLOSE_AFTER_MS));
  server.close(); // stop accepting new connections; open sockets (incl. SSE) are left alone
  const refreshStopped = wikiRefresh?.then((refresher) => refresher.stopWikiRefresh()).catch(() => {});

  const deadline = Date.now() + GRACEFUL_SHUTDOWN_MAX_WAIT_MS;
  while (runsInFlight() > 0 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  if (runsInFlight() > 0) {
    console.error(`[serve-site] shutdown wait exhausted with ${runsInFlight()} run(s) still active; exiting anyway.`);
  }

  await refreshStopped;
  await shutdownObservability();
  process.exit(0);
}

for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => gracefulShutdown(signal));
}
