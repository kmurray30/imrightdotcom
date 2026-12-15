/**
 * Keeps the span index current with English Wikipedia, inside the web
 * server (the embedding model and the index are already loaded there).
 * On when WIKI_REFRESH=on and WIKI_SEARCH_PROVIDER=spans; needs
 * WIKIMEDIA_USER_AGENT (wikimedia.js).
 *
 * - Poller: every few minutes, reads Wikipedia's recent changes (articles
 *   edited, created, moved or deleted) from where it last stopped and puts
 *   their page ids in wiki_refresh_queue. Its first run starts 30 days
 *   back, as far as recent changes go.
 * - Workers: take queued pages an hour after their first unprocessed edit
 *   (so a burst of edits is one refresh), newest first, so current events
 *   go ahead of any backlog. A page already at its latest revision is
 *   skipped; otherwise its HTML is fetched, its spans extracted and the
 *   stored rows brought up to date (pageSpans.js), embedding only new text.
 * - Backfill (once): the index was built from a 2026-09-30 snapshot and
 *   recent changes only go back 30 days, so it compares every indexed
 *   page's stored revision with Wikipedia's latest and queues the stale
 *   ones, and queues articles created or moved into articles since. It
 *   only uses request slots nobody else is waiting for.
 *
 * All Wikipedia traffic shares one throttle; queue, cursors and progress
 * are in Postgres, so a deploy resumes where the last one stopped. One
 * process at a time runs it (an advisory lock): during a deploy the new
 * server waits for the old one to exit.
 */
import pg from 'pg';
import { getPool, shouldUseSsl } from '../db/pool.js';
import { createWikimediaClient } from './wikimedia.js';
import { diffPage, readPageRows, writePage, removePage } from './pageSpans.js';
import { SPANS_TABLE } from '../../pipeline/stages/wiki_searcher/spansTable.js';
import { startLoadingSpanIndex, syncDelta, applyDelta, INDEX_DELTA_SQL } from '../../pipeline/stages/wiki_searcher/spanIndex.js';
import { embedPassages } from '../../pipeline/stages/wiki_searcher/arcticEmbeddings.js';
import { extractSpansParallel, configureSpanWorkers } from '../../tools/wiki-index/spanWorkerPool.js';
import { SPAN_OPTIONS } from '../../tools/wiki-index/embeddingIndex.js';

const QUEUE_TABLE = 'wiki_refresh_queue';
const PAGES_TABLE = 'wiki_refresh_pages';
const STATE_TABLE = 'wiki_refresh_state';

const SCHEMA_SQL = [
  `CREATE TABLE IF NOT EXISTS ${QUEUE_TABLE} (
    page_id     BIGINT PRIMARY KEY,
    first_seen  TIMESTAMPTZ NOT NULL,       -- its oldest unprocessed change: due an hour after
    revision    BIGINT NOT NULL DEFAULT 0,  -- the newest revision seen for it
    priority    SMALLINT NOT NULL,          -- 0: recent changes, 1: backfill
    attempts    INT NOT NULL DEFAULT 0,
    retry_at    TIMESTAMPTZ
  )`,
  `CREATE INDEX IF NOT EXISTS ${QUEUE_TABLE}_due ON ${QUEUE_TABLE} (priority, first_seen DESC)`,
  // The revision each refreshed page's rows were brought up to (kept rows keep their own version_identifier).
  `CREATE TABLE IF NOT EXISTS ${PAGES_TABLE} (
    page_id       BIGINT PRIMARY KEY,
    revision      BIGINT NOT NULL,
    refreshed_at  TIMESTAMPTZ NOT NULL DEFAULT now()
  )`,
  `CREATE TABLE IF NOT EXISTS ${STATE_TABLE} (
    name        TEXT PRIMARY KEY,
    value       JSONB NOT NULL,
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
  )`,
];

const LOCK_SQL = "SELECT pg_try_advisory_lock(hashtext('imright_wiki_refresh')) AS locked";
const DEBOUNCE = "interval '1 hour'";
const BATCH_PAGES = 50; // the API's limit of page ids per query
const LANES = 2; // batches in flight: one's pages download while the other's are extracted, embedded and written
const POLL_MS = 5 * 60_000;
const RECENT_CHANGES_DAYS = 30;
const BACKFILL_SINCE = process.env.WIKI_REFRESH_BACKFILL_SINCE || '2026-09-30T00:00:00Z'; // the snapshot the index was built from
const MAX_ATTEMPTS = 8;
const PRIORITY = { poll: 0, pages: 1, backfill: 2 };

let log = (text) => console.error(`[wiki-refresh] ${text}`);
let shuttingDown = false;
let supervisor = null;
let current = null; // the running attempt: { stop() }

/** Starts the refresher in the background (once). */
export function startWikiRefresh(options = {}) {
  if (options.log) log = options.log;
  if (!supervisor) supervisor = supervise(options);
  return supervisor;
}

/** Stops it: lets the batches in hand finish (bounded), then releases the lock. */
export async function stopWikiRefresh({ timeoutMs = 60_000 } = {}) {
  shuttingDown = true;
  if (!supervisor) return;
  current?.stop();
  await Promise.race([supervisor, new Promise((resolve) => setTimeout(resolve, timeoutMs).unref())]);
}

async function supervise(options) {
  while (!shuttingDown) {
    try {
      await runRefresher(options);
    } catch (error) {
      log(`stopped: ${error.stack || error.message}`);
    }
    if (!shuttingDown) await new Promise((resolve) => setTimeout(resolve, 60_000).unref());
  }
}

async function runRefresher({ client: wiki = null, connectionString = process.env.DATABASE_URL, idleMs = 30_000, statsMs = 10 * 60_000 } = {}) {
  const pool = getPool();
  if (!pool) throw new Error('DATABASE_URL is not set');
  wiki ??= createWikimediaClient({ userAgent: process.env.WIKIMEDIA_USER_AGENT, perMinute: Number(process.env.WIKI_REFRESH_PER_MINUTE) || 180, log });
  const index = await startLoadingSpanIndex();
  if (shuttingDown) return;

  // One refresher at a time: the lock lives as long as this connection.
  const lockClient = new pg.Client({ connectionString, ssl: shouldUseSsl(connectionString) ? { rejectUnauthorized: false } : false, keepAlive: true });
  let lockLost = false;
  lockClient.on('error', () => {
    lockLost = true;
  });
  await lockClient.connect();
  try {
    for (let waited = 0; ; waited++) {
      const { rows: [{ locked }] } = await lockClient.query(LOCK_SQL);
      if (locked) break;
      if (waited === 0) log('another server is refreshing; waiting for it to stop');
      await new Promise((resolve) => setTimeout(resolve, 15_000).unref());
      if (shuttingDown) return;
    }
    for (const sql of [...SCHEMA_SQL, ...INDEX_DELTA_SQL]) await pool.query(sql);
    const caughtUp = await syncDelta(index, (sql, params) => pool.query(sql, params));
    if (caughtUp > 0) log(`applied ${caughtUp} index change(s) the previous server made after this one loaded`);
    configureSpanWorkersOnce();

    const run = new RefreshRun({ pool, wiki, index, idleMs, statsMs, isLockLost: () => lockLost });
    current = run;
    await run.start();
  } finally {
    current = null;
    await lockClient.end().catch(() => {});
  }
}

let workersConfigured = false;
function configureSpanWorkersOnce() {
  if (workersConfigured) return;
  configureSpanWorkers(1); // ~85 ms of parsing per article; one thread keeps up with the request rate
  workersConfigured = true;
}

/** Dedupes queue entries by page (oldest change, newest revision, most urgent priority) and adds them. */
async function enqueue(db, entries) {
  const byPage = new Map();
  for (const entry of entries) {
    if (!(entry.pageId > 0)) continue;
    const at = new Date(entry.at).getTime();
    const seen = byPage.get(entry.pageId);
    if (!seen) byPage.set(entry.pageId, { at, revision: entry.revision || 0, priority: entry.priority });
    else {
      seen.at = Math.min(seen.at, at);
      seen.revision = Math.max(seen.revision, entry.revision || 0);
      seen.priority = Math.min(seen.priority, entry.priority);
    }
  }
  if (byPage.size === 0) return 0;
  const pages = [...byPage];
  await db.query(
    `INSERT INTO ${QUEUE_TABLE} (page_id, first_seen, revision, priority)
     SELECT * FROM unnest($1::bigint[], $2::timestamptz[], $3::bigint[], $4::smallint[])
     ON CONFLICT (page_id) DO UPDATE SET
       first_seen = LEAST(${QUEUE_TABLE}.first_seen, EXCLUDED.first_seen),
       revision = GREATEST(${QUEUE_TABLE}.revision, EXCLUDED.revision),
       priority = LEAST(${QUEUE_TABLE}.priority, EXCLUDED.priority)`,
    [pages.map(([id]) => id), pages.map(([, p]) => new Date(p.at).toISOString()), pages.map(([, p]) => p.revision), pages.map(([, p]) => p.priority)]
  );
  return byPage.size;
}

/**
 * Takes pages off the queue once refreshed up to `revision`. A page that
 * saw a newer revision meanwhile stays, due again an hour from now.
 */
async function resolveQueue(db, pageId, revision) {
  const { rowCount } = await db.query(`DELETE FROM ${QUEUE_TABLE} WHERE page_id = $1 AND revision <= $2`, [pageId, revision]);
  if (rowCount === 0) await db.query(`UPDATE ${QUEUE_TABLE} SET first_seen = now(), attempts = 0, retry_at = NULL WHERE page_id = $1`, [pageId]);
}

async function readState(db, name) {
  const { rows: [row] } = await db.query(`SELECT value FROM ${STATE_TABLE} WHERE name = $1`, [name]);
  return row?.value ?? null;
}

async function writeState(db, name, value) {
  await db.query(
    `INSERT INTO ${STATE_TABLE} (name, value) VALUES ($1, $2) ON CONFLICT (name) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [name, JSON.stringify(value)]
  );
}

async function inTransaction(pool, fn) {
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    const result = await fn(db);
    await db.query('COMMIT');
    return result;
  } catch (error) {
    await db.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    db.release();
  }
}

class RefreshRun {
  constructor({ pool, wiki, index, idleMs, statsMs, isLockLost }) {
    Object.assign(this, { pool, wiki, index, idleMs, statsMs, isLockLost });
    this.stopping = false;
    this.wakers = new Set();
    this.inFlight = new Set();
    this.claiming = Promise.resolve();
    this.stats = RefreshRun.emptyStats();
  }

  static emptyStats() {
    return { pages: 0, unchanged: 0, gone: 0, failed: 0, embedded: 0, removed: 0, updated: 0, queued: 0, backfillQueued: 0 };
  }

  stop() {
    this.stopping = true;
    for (const wake of this.wakers) wake();
  }

  get done() {
    if (this.isLockLost() && !this.stopping) {
      log('lost the database connection holding the lock; stopping');
      this.stop();
    }
    return this.stopping || shuttingDown;
  }

  /** Sleeps, waking early on stop. */
  pause(ms) {
    return new Promise((resolve) => {
      const wake = () => {
        clearTimeout(timer);
        this.wakers.delete(wake);
        resolve();
      };
      const timer = setTimeout(wake, ms);
      timer.unref();
      this.wakers.add(wake);
    });
  }

  async start() {
    await this.bootstrap();
    log(`running (${LANES} workers, up to ${process.env.WIKI_REFRESH_PER_MINUTE || 180} Wikipedia requests a minute)`);
    const statsTimer = setInterval(() => this.logStats().catch((error) => log(`stats: ${error.message}`)), this.statsMs);
    statsTimer.unref();
    try {
      await Promise.all([
        this.loop('poller', () => this.pollRecentChanges(), POLL_MS),
        ...Array.from({ length: LANES }, (_, lane) => this.loop(`worker ${lane + 1}`, () => this.workBatch(), 0)),
        this.loop('backfill', () => this.backfillStep(), 0),
      ]);
    } finally {
      clearInterval(statsTimer);
    }
  }

  /** Runs `step` until stopped. A step returns how long to wait before the next (or nothing for `every`); an error waits a minute. */
  async loop(name, step, every) {
    while (!this.done) {
      let wait = every;
      try {
        const next = await step();
        if (typeof next === 'number') wait = next;
      } catch (error) {
        log(`${name}: ${error.message}`);
        wait = 60_000;
      }
      if (wait > 0 && !this.done) await this.pause(wait);
    }
  }

  async bootstrap() {
    if (await readState(this.pool, 'recentchanges')) return;
    const start = new Date(Date.now() - RECENT_CHANGES_DAYS * 86_400_000).toISOString().replace(/\.\d+Z$/, 'Z');
    await inTransaction(this.pool, async (db) => {
      await writeState(db, 'recentchanges', { start, lastRcid: 0 });
      // The backfill covers the changes from the snapshot up to where recent changes start.
      await writeState(db, 'backfill', { since: BACKFILL_SINCE, until: start, step: 'create', cont: null, after: 0 });
    });
    log(`first run: reading recent changes from ${start}; backfilling ${BACKFILL_SINCE} to then`);
  }

  // ---------------------------------------------------------------- poller

  /** Reads recent changes from the saved cursor to now, queueing the pages; returns when caught up. */
  async pollRecentChanges() {
    let state = await readState(this.pool, 'recentchanges');
    const rcstart = state.start; // the same for every page of this read; rccontinue moves it along
    let cont = null;
    while (!this.done) {
      const json = await this.wiki.api({
        action: 'query',
        list: 'recentchanges',
        rcnamespace: '0|2|118', // articles, plus user pages and drafts for moves into articles
        rctype: 'edit|new|log',
        rcprop: 'ids|title|timestamp|loginfo',
        rcdir: 'newer',
        rcstart,
        rclimit: '500',
        ...(cont ? { rccontinue: cont } : {}),
      }, { priority: PRIORITY.poll });
      const changes = json.query?.recentchanges ?? [];
      const entries = [];
      const deletedTitles = [];
      let { start, lastRcid } = state;
      for (const rc of changes) {
        if (rc.timestamp < state.start || (rc.timestamp === state.start && rc.rcid <= state.lastRcid)) continue;
        if (rc.timestamp !== start) [start, lastRcid] = [rc.timestamp, 0];
        lastRcid = Math.max(lastRcid, rc.rcid);
        const at = rc.timestamp;
        if (rc.type === 'edit' || rc.type === 'new') {
          if (rc.ns === 0) entries.push({ pageId: rc.pageid, at, revision: rc.revid, priority: 0 });
        } else if (rc.logtype === 'move') {
          if (rc.ns === 0 || rc.logparams?.target_ns === 0) entries.push({ pageId: rc.pageid, at, priority: 0 });
        } else if (rc.logtype === 'delete' && rc.ns === 0) {
          entries.push({ pageId: rc.pageid, at, priority: 0 }); // a restored page has its id back
          if (rc.logaction === 'delete') deletedTitles.push({ title: rc.title, at });
        }
      }
      const next = { start, lastRcid };
      await inTransaction(this.pool, async (db) => {
        if (deletedTitles.length > 0) {
          // A deleted page's change carries no page id: find it by title.
          const { rows } = await db.query(
            `SELECT DISTINCT title, page_id FROM ${SPANS_TABLE} WHERE title = ANY($1::text[]) AND page_id IS NOT NULL`,
            [deletedTitles.map((d) => d.title)]
          );
          const atByTitle = new Map(deletedTitles.map((d) => [d.title, d.at]));
          for (const row of rows) entries.push({ pageId: Number(row.page_id), at: atByTitle.get(row.title), priority: 0 });
        }
        this.stats.queued += await enqueue(db, entries);
        await writeState(db, 'recentchanges', next);
      });
      state = next;
      cont = json.continue?.rccontinue;
      if (!cont) return;
    }
  }

  // ---------------------------------------------------------------- workers

  /** Due pages not already in another worker's hands, newest change first. */
  claim() {
    const claimed = this.claiming.then(async () => {
      const { rows } = await this.pool.query(
        `SELECT page_id, revision, attempts FROM ${QUEUE_TABLE}
         WHERE first_seen < now() - ${DEBOUNCE} AND (retry_at IS NULL OR retry_at <= now()) AND NOT (page_id = ANY($1::bigint[]))
         ORDER BY priority, first_seen DESC LIMIT ${BATCH_PAGES}`,
        [[...this.inFlight]]
      );
      const pages = rows.map((row) => ({ pageId: Number(row.page_id), queuedRevision: Number(row.revision), attempts: row.attempts }));
      for (const page of pages) this.inFlight.add(page.pageId);
      return pages;
    });
    this.claiming = claimed.catch(() => {});
    return claimed;
  }

  /** The revision each page's stored rows are at (0 when it has none). */
  async storedRevisions(pageIds) {
    const revisions = new Map();
    const { rows: refreshed } = await this.pool.query(`SELECT page_id, revision FROM ${PAGES_TABLE} WHERE page_id = ANY($1::bigint[])`, [pageIds]);
    for (const row of refreshed) revisions.set(Number(row.page_id), Number(row.revision));
    const rest = pageIds.filter((id) => !revisions.has(id));
    if (rest.length > 0) {
      const { rows } = await this.pool.query(
        `SELECT page_id, max(version_identifier) AS revision FROM ${SPANS_TABLE} WHERE page_id = ANY($1::bigint[]) GROUP BY page_id`,
        [rest]
      );
      for (const row of rows) revisions.set(Number(row.page_id), Number(row.revision));
    }
    return revisions;
  }

  async failed(pages, error) {
    this.stats.failed += pages.length;
    const ids = pages.map((page) => page.pageId);
    const { rows } = await this.pool.query(
      `UPDATE ${QUEUE_TABLE} SET attempts = attempts + 1, retry_at = now() + make_interval(mins => LEAST(1440, power(2, attempts))::int)
       WHERE page_id = ANY($1::bigint[]) RETURNING page_id, attempts`,
      [ids]
    );
    const givenUp = rows.filter((row) => row.attempts >= MAX_ATTEMPTS).map((row) => Number(row.page_id));
    if (givenUp.length > 0) {
      await this.pool.query(`DELETE FROM ${QUEUE_TABLE} WHERE page_id = ANY($1::bigint[])`, [givenUp]);
      log(`gave up on page(s) ${givenUp.join(', ')} after ${MAX_ATTEMPTS} attempts: ${error.message}`);
    }
  }

  /** One batch of due pages, start to finish. Returns how long to wait when there was nothing to do. */
  async workBatch() {
    const claimed = await this.claim();
    if (claimed.length === 0) return this.idleMs;
    try {
      await this.refreshPages(claimed);
    } catch (error) {
      await this.failed(claimed, error).catch(() => {});
      throw error;
    } finally {
      for (const page of claimed) this.inFlight.delete(page.pageId);
    }
    return 0;
  }

  async refreshPages(claimed) {
    const ids = claimed.map((page) => page.pageId);
    const [info, stored] = await Promise.all([
      this.wiki.api({ action: 'query', prop: 'info', pageids: ids.join('|') }, { priority: PRIORITY.pages }),
      this.storedRevisions(ids),
    ]);
    const live = new Map((info.query?.pages ?? []).map((page) => [page.pageid, page]));
    const toFetch = [];
    for (const page of claimed) {
      const now = live.get(page.pageId);
      if (!now || now.missing || now.invalid || now.redirect || now.ns !== 0) {
        await this.removeGonePage(page);
      } else if ((stored.get(page.pageId) ?? 0) >= now.lastrevid) {
        this.stats.unchanged++;
        await resolveQueue(this.pool, page.pageId, now.lastrevid);
      } else {
        toFetch.push({ ...page, title: now.title, revision: now.lastrevid });
      }
    }
    if (toFetch.length === 0 || this.done) return;

    // Download and extract.
    const fetched = await Promise.all(toFetch.map((page) => this.wiki.html(page.revision).then((html) => ({ page, html }), (error) => ({ page, error }))));
    const failures = fetched.filter((f) => f.error);
    if (failures.length > 0) await this.failed(failures.map((f) => f.page), failures[0].error);
    const hidden = fetched.filter((f) => !f.error && f.html === null);
    for (const { page } of hidden) await resolveQueue(this.pool, page.pageId, page.revision); // its latest revision can't be read; wait for the next
    const ready = fetched.filter((f) => !f.error && f.html !== null);
    const extracted = await extractSpansParallel(ready.map(({ page, html }) => ({ title: page.title, html })), SPAN_OPTIONS);
    const work = [];
    for (let i = 0; i < ready.length; i++) {
      const { page } = ready[i];
      if (extracted[i].error) {
        await this.failed([page], new Error(`extraction failed: ${extracted[i].error}`));
        continue;
      }
      const stored = await readPageRows(this.pool, page);
      const diff = diffPage(stored.rows, extracted[i].spans, page);
      work.push({ page, stored, diff, unembedded: extracted[i].unembedded });
    }

    // Embed every page's new text in one call, then write each page in its own transaction.
    const texts = work.flatMap(({ page, diff }) => diff.inserts.map((span) => `${page.title} — ${span.section}: ${span.text}`));
    const vectors = texts.length > 0 ? await embedPassages(texts) : [];
    let offset = 0;
    for (const { page, stored, diff, unembedded } of work) {
      const pageVectors = vectors.slice(offset, offset + diff.inserts.length);
      offset += diff.inserts.length;
      try {
        const change = await inTransaction(this.pool, async (db) => {
          const written = await writePage(db, this.index, page, stored, diff, pageVectors, unembedded);
          await db.query(
            `INSERT INTO ${PAGES_TABLE} (page_id, revision) VALUES ($1, $2)
             ON CONFLICT (page_id) DO UPDATE SET revision = EXCLUDED.revision, refreshed_at = now()`,
            [page.pageId, page.revision]
          );
          await resolveQueue(db, page.pageId, Math.max(page.revision, page.queuedRevision));
          return written;
        });
        applyDelta(this.index, change, change.seq);
        this.stats.pages++;
        this.stats.embedded += diff.inserts.length;
        this.stats.removed += diff.removes.length;
        this.stats.updated += diff.updates.length;
      } catch (error) {
        await this.failed([page], error);
        log(`page ${page.pageId} (${page.title}): ${error.message}`);
      }
    }
  }

  async removeGonePage(page) {
    const change = await inTransaction(this.pool, async (db) => {
      const removed = await removePage(db, this.index, page.pageId);
      await db.query(`DELETE FROM ${PAGES_TABLE} WHERE page_id = $1`, [page.pageId]);
      await db.query(`DELETE FROM ${QUEUE_TABLE} WHERE page_id = $1 AND revision <= $2`, [page.pageId, page.queuedRevision]);
      return removed;
    });
    applyDelta(this.index, change, change.seq);
    this.stats.gone++;
    this.stats.removed += change.removed.length;
  }

  // ---------------------------------------------------------------- backfill

  /**
   * One step of the one-time backfill, using only request slots nobody
   * else wants: first the articles created, then those moved into
   * articles, since the snapshot; then every indexed page, 50 at a time,
   * queued when Wikipedia has a newer revision than the stored one.
   */
  async backfillStep() {
    const state = await readState(this.pool, 'backfill');
    if (!state || state.step === 'done') return 60 * 60_000;
    if (state.step === 'create' || state.step === 'move') return this.backfillLog(state);
    return this.backfillSweep(state);
  }

  async backfillLog(state) {
    const json = await this.wiki.api({
      action: 'query',
      list: 'logevents',
      letype: state.step,
      ...(state.step === 'create' ? { lenamespace: '0' } : {}),
      leprop: 'ids|title|type|timestamp|details',
      ledir: 'newer',
      lestart: state.since,
      leend: state.until,
      lelimit: '500',
      ...(state.cont ? { lecontinue: state.cont } : {}),
    }, { priority: PRIORITY.backfill });
    const entries = [];
    for (const event of json.query?.logevents ?? []) {
      const pageId = event.logpage || event.pageid;
      if (state.step === 'create' || event.params?.target_ns === 0) entries.push({ pageId, at: event.timestamp, priority: 1 });
    }
    const cont = json.continue?.lecontinue ?? null;
    const next = cont ? { ...state, cont } : { ...state, step: state.step === 'create' ? 'move' : 'sweep', cont: null };
    await inTransaction(this.pool, async (db) => {
      this.stats.backfillQueued += await enqueue(db, entries);
      await writeState(db, 'backfill', next);
    });
    if (next.step !== state.step) log(`backfill: ${state.step} log read; next: ${next.step}`);
    return 0;
  }

  async backfillSweep(state) {
    const { rows } = await this.pool.query(
      `SELECT page_id, max(version_identifier) AS revision FROM ${SPANS_TABLE}
       WHERE page_id > $1 GROUP BY page_id ORDER BY page_id LIMIT ${BATCH_PAGES}`,
      [state.after]
    );
    if (rows.length === 0) {
      await writeState(this.pool, 'backfill', { ...state, step: 'done' });
      log('backfill: every indexed page checked');
      return 0;
    }
    const ids = rows.map((row) => Number(row.page_id));
    const stored = new Map(rows.map((row) => [Number(row.page_id), Number(row.revision)]));
    const { rows: refreshed } = await this.pool.query(`SELECT page_id, revision FROM ${PAGES_TABLE} WHERE page_id = ANY($1::bigint[])`, [ids]);
    for (const row of refreshed) stored.set(Number(row.page_id), Number(row.revision));
    const info = await this.wiki.api({ action: 'query', prop: 'info', pageids: ids.join('|') }, { priority: PRIORITY.backfill });
    const live = new Map((info.query?.pages ?? []).map((page) => [page.pageid, page]));
    const due = new Date(Date.now() - 2 * 3_600_000).toISOString();
    const entries = [];
    for (const id of ids) {
      const now = live.get(id);
      const stale = !now || now.missing || now.redirect || now.ns !== 0 || now.lastrevid > stored.get(id);
      if (stale) entries.push({ pageId: id, at: due, revision: now?.lastrevid || 0, priority: 1 });
    }
    await inTransaction(this.pool, async (db) => {
      this.stats.backfillQueued += await enqueue(db, entries);
      await writeState(db, 'backfill', { ...state, after: ids.at(-1), checked: (state.checked || 0) + ids.length });
    });
    return 0;
  }

  // ---------------------------------------------------------------- stats

  async logStats() {
    const { rows: [queue] } = await this.pool.query(
      `SELECT count(*)::bigint AS total, count(*) FILTER (WHERE first_seen < now() - ${DEBOUNCE})::bigint AS due FROM ${QUEUE_TABLE}`
    );
    const backfill = await readState(this.pool, 'backfill');
    const { stats } = this;
    const { requests, throttled, failed } = this.wiki.stats;
    const { added, removedCount } = this.index.delta;
    log(
      `last ${this.statsMs / 60_000} min: ${stats.pages} pages refreshed (${stats.embedded} spans embedded, ${stats.updated} moved, ${stats.removed} removed), ` +
      `${stats.unchanged} already current, ${stats.gone} gone, ${stats.failed} failed; ${stats.queued} queued from recent changes, ${stats.backfillQueued} from the backfill. ` +
      `Queue ${Number(queue.total).toLocaleString()} (${Number(queue.due).toLocaleString()} due). Requests ${requests} (${throttled} throttled, ${failed} failed). ` +
      `Backfill: ${backfill?.step}${backfill?.step === 'sweep' ? ` (${(backfill.checked || 0).toLocaleString()} pages checked)` : ''}. ` +
      `Index since build: +${added.toLocaleString()} −${removedCount.toLocaleString()}.`
    );
    this.stats = RefreshRun.emptyStats();
    Object.assign(this.wiki.stats, { requests: 0, throttled: 0, failed: 0 });
  }
}
