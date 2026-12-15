/**
 * Writes the cited-span index (wiki_citation_spans and
 * wiki_citation_spans_unembedded) for the offline builds
 * (scripts/build-index-from-wikimedia.js, scripts/build-index-from-ndjson.js),
 * plus the connection-retry helpers they share.
 */
import { createHash } from 'crypto';
import { SPANS_TABLE } from '../../pipeline/stages/wiki_searcher/spansTable.js';
import { Readable } from 'stream';
import { pipeline as streamPipeline } from 'stream/promises';
import copyStreams from 'pg-copy-streams';
import { getPool } from '../../server/db/pool.js';
import { embedPassages, ARCTIC_DIMS } from '../../pipeline/stages/wiki_searcher/arcticEmbeddings.js';
import { extractSpansParallel } from './spanWorkerPool.js';
import { binaryCopyRows, encodeText, encodeInt4, encodeInt8, encodeJsonb, encodeHalfvec } from './vectorCopy.js';
/** True only when both copies carry numeric versions and `a`'s is older; otherwise the later copy wins. */
function isOlderVersion(a, b) {
  const va = String(a.versionIdentifier ?? '');
  const vb = String(b.versionIdentifier ?? '');
  return /^\d+$/.test(va) && /^\d+$/.test(vb) && BigInt(va) < BigInt(vb);
}

/**
 * True when what's stored for a title is the incoming revision or a newer
 * one, so there is nothing to write. The snapshot can carry an older copy of
 * a title in a later chunk; it must not overwrite the newer rows.
 */
function isStoredVersionCurrent(stored, incoming) {
  if (stored == null || incoming == null) return false;
  const s = String(stored);
  const i = String(incoming);
  if (/^\d+$/.test(s) && /^\d+$/.test(i)) return BigInt(s) >= BigInt(i);
  return s === i;
}

/**
 * Newest stored revision for each of the articles' titles and page_ids (a
 * renamed page's rows sit under its old title but share the page_id).
 * One query; both columns are indexed.
 */
async function readStoredVersions(client, articles) {
  const { rows } = await client.query(
    `SELECT title, page_id, max(version_identifier) AS version_identifier FROM ${SPANS_TABLE}
     WHERE title = ANY($1::text[]) OR page_id = ANY($2::bigint[]) GROUP BY title, page_id`,
    [articles.map((a) => a.title), articles.map((a) => a.pageId).filter((id) => id != null)]
  );
  const byTitle = new Map();
  const byPageId = new Map();
  const keepNewest = (map, key, version) => {
    if (key == null || version == null) return;
    const current = map.get(key);
    if (current == null || isStoredVersionCurrent(version, current)) map.set(key, version);
  };
  for (const row of rows) {
    keepNewest(byTitle, row.title, row.version_identifier);
    keepNewest(byPageId, row.page_id == null ? null : String(row.page_id), row.version_identifier);
  }
  return {
    /** True when the table already holds this article's revision or a newer one, under this title or this page_id. */
    isCurrent: ({ title, pageId, versionIdentifier }) =>
      isStoredVersionCurrent(byTitle.get(title), versionIdentifier) ||
      (pageId != null && isStoredVersionCurrent(byPageId.get(String(pageId)), versionIdentifier)),
  };
}

/** Advisory-lock keys for a batch's titles and page_ids: sorted, deduplicated, as int8 strings for a bigint[] parameter. */
function lockKeysFor(targets) {
  const keys = new Set();
  for (const { title, pageId } of targets) {
    keys.add(BigInt.asIntN(64, BigInt('0x' + createHash('sha1').update(title).digest('hex').slice(0, 16))));
    if (pageId != null) keys.add(BigInt(pageId)); // page ids are small positive numbers: no overlap with the hashes in practice, and a collision only over-serializes
  }
  return [...keys].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)).map(String);
}

const DB_RETRY_BASE_DELAY_MS = 2000;
const DB_RETRY_MAX_DELAY_MS = 60_000; // cap backoff so "retry forever" doesn't mean waiting an hour between attempts
// Errors that are NOT a dead connection (a bad row, a transient server
// error, a worker crash, an embedding failure) are retried too, but not
// forever: after this many attempts the batch is given up on and the caller
// records it (build-index-from-wikimedia.js keeps the chunk re-runnable).
const OTHER_ERROR_MAX_ATTEMPTS = 4;

// Error signatures that mean "the connection itself is the problem" (a flaky
// tunnel dropping/reconnecting) as opposed to a real bug in the query or
// data — only these are worth retrying forever. Node's network error codes
// plus Postgres's connection-related SQLSTATEs (57P0x admin/crash shutdown,
// 08xxx connection_exception family) and our own statement_timeout firing
// (57014) all indicate the session is dead, not that the write was wrong.
// "Connection terminated unexpectedly" has no .code at all (it's a plain
// Error thrown by pg's own client.js), hence the message-based fallback.
const RETRYABLE_ERROR_CODES = new Set([
  'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EPIPE', 'EHOSTUNREACH', 'ENETUNREACH', 'EAI_AGAIN',
  '57P01', '57P02', '57P03',
  '08000', '08001', '08003', '08004', '08006',
  '57014',
]);
const RETRYABLE_ERROR_MESSAGES = ['Connection terminated unexpectedly', 'Connection terminated due to connection timeout'];

/** A readable reason for any error: a socket error with several addresses (AggregateError) has an empty message but a code. */
export function describeError(error) {
  return error?.message || error?.code || error?.errors?.[0]?.message || error?.errors?.[0]?.code || error?.name || String(error);
}

export function isRetryableConnectionError(error) {
  if (error?.code && RETRYABLE_ERROR_CODES.has(error.code)) return true;
  return typeof error?.message === 'string' && RETRYABLE_ERROR_MESSAGES.some((msg) => error.message.includes(msg));
}

let logConnectionWarning = console.error;

/**
 * Redirects this module's connection-drop warnings (below) away from a bare
 * console.error — e.g. so a caller with its own live display (the progress
 * table in build-index-from-wikimedia.js) can redraw around them instead of
 * having them print mid-table and desync its in-place cursor tracking.
 * Defaults to console.error, so nothing changes for callers that never call
 * this (build-index-from-ndjson.js).
 */
export function setConnectionWarningLogger(fn) {
  logConnectionWarning = fn;
}

// =====================================================================
// Cited spans (wiki_citation_spans): the rebuilt index. One row per
// citation group inside a paragraph — the text that group supports, plus its
// citations — extracted from Wikimedia's rendered HTML by spanExtractor.js
// and embedded with arctic-embed-m-v1.5 (arcticEmbeddings.js). Nothing
// uncited is stored.
// =====================================================================

export { SPANS_TABLE };
/**
 * Which content units become spans. Measured on a 500-article Enterprise
 * sample (scripts/sample-article-structure.js): paragraphs hold 83% of cited
 * text, table rows 14%, list items 3%; rows and items add ~21% more spans
 * (7.7M of 37M projected). Both are in: dropping a kind later is one DELETE
 * by `kind`, adding one later means re-reading the whole snapshot.
 */
export const SPAN_OPTIONS = { includeListItems: true, includeTableRows: true };

const SPANS_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS ${SPANS_TABLE} (
    id                 BIGSERIAL PRIMARY KEY,
    title              TEXT NOT NULL,
    page_id            BIGINT,
    version_identifier BIGINT,
    section            TEXT NOT NULL,
    kind               TEXT NOT NULL,
    unit_index         INT NOT NULL,
    span_index         INT NOT NULL,
    span_text          TEXT NOT NULL,
    citations          JSONB NOT NULL,
    embedding          halfvec(${ARCTIC_DIMS}) NOT NULL,
    updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (title, kind, unit_index, span_index)
  )`;

/** Same columns as the COPY below, minus id/updated_at (the table's defaults fill those on INSERT). */
const SPAN_COLUMNS = ['title', 'page_id', 'version_identifier', 'section', 'kind', 'unit_index', 'span_index', 'span_text', 'citations', 'embedding'];

/**
 * Cited spans that are stored but not embedded: their citations are all
 * offline (a book with no url, a short footnote, a plain-text reference, an
 * excluded host) or the span is under the size floor. Same locator and
 * content columns as the embedded table, so a span can be found by the same
 * key, plus why it is here. Kept so a later change of rules never needs the
 * snapshot again.
 */
export const UNEMBEDDED_TABLE = 'wiki_citation_spans_unembedded';
const UNEMBEDDED_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS ${UNEMBEDDED_TABLE} (
    id                 BIGSERIAL PRIMARY KEY,
    title              TEXT NOT NULL,
    page_id            BIGINT,
    version_identifier BIGINT,
    section            TEXT NOT NULL,
    kind               TEXT NOT NULL,
    unit_index         INT NOT NULL,
    span_index         INT NOT NULL,
    span_text          TEXT NOT NULL,
    citations          JSONB NOT NULL,
    reason             TEXT NOT NULL,
    updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (title, kind, unit_index, span_index)
  )`;
const UNEMBEDDED_COLUMNS = ['title', 'page_id', 'version_identifier', 'section', 'kind', 'unit_index', 'span_index', 'span_text', 'citations', 'reason'];

/**
 * Creates the spans table if needed and round-trips one known vector through
 * the exact binary COPY path the build uses, so an encoding mismatch fails
 * here — before any real rows — instead of silently storing garbage vectors.
 */
/**
 * Runs `fn(client)` holding a database-wide advisory lock, so build processes
 * starting at the same moment don't race on CREATE … IF NOT EXISTS (which
 * Postgres does not make safe under concurrency: both see "missing", one
 * fails with a duplicate-key error on the system catalog).
 */
export async function withSchemaLock(fn) {
  const pool = getPool();
  if (!pool) throw new Error('DATABASE_URL is not set.');
  const client = await pool.connect();
  try {
    await client.query("SELECT pg_advisory_lock(hashtext('imright_build_schema'))");
    return await fn(client);
  } finally {
    await client.query("SELECT pg_advisory_unlock(hashtext('imright_build_schema'))").catch(() => {});
    client.release();
  }
}

export async function ensureSpansTable() {
  const pool = getPool();
  if (!pool) throw new Error('DATABASE_URL is not set; cannot create the wiki citation span index.');
  await withSchemaLock(async (client) => {
    await client.query(SPANS_TABLE_SQL);
    await client.query(`CREATE INDEX IF NOT EXISTS ${SPANS_TABLE}_page_id ON ${SPANS_TABLE} (page_id)`);
    await client.query(UNEMBEDDED_TABLE_SQL);
    await client.query(`CREATE INDEX IF NOT EXISTS ${UNEMBEDDED_TABLE}_page_id ON ${UNEMBEDDED_TABLE} (page_id)`);
  });

  const probe = Array.from({ length: ARCTIC_DIMS }, (_, i) => Math.sin(i + 1) / 10);
  const client = await pool.connect();
  try {
    await client.query(`CREATE TEMP TABLE encoding_check (id bigint, embedding halfvec(${ARCTIC_DIMS}))`);
    await streamPipeline(
      Readable.from([binaryCopyRows([[encodeInt8(1), encodeHalfvec(probe)]])]),
      client.query(copyStreams.from('COPY encoding_check (id, embedding) FROM STDIN (FORMAT binary)'))
    );
    const { rows: [{ text }] } = await client.query('SELECT embedding::text AS text FROM encoding_check');
    const stored = JSON.parse(text);
    const worst = Math.max(...stored.map((v, i) => Math.abs(v - probe[i])));
    if (stored.length !== ARCTIC_DIMS || !(worst < 1e-3)) {
      throw new Error(`halfvec binary encoding check failed (dims ${stored.length}, worst error ${worst}) — nothing was written`);
    }
    await client.query('DROP TABLE encoding_check');
  } finally {
    client.release();
  }
}

function toInt8OrNull(value) {
  return value == null || value === '' ? null : encodeInt8(value);
}

/**
 * One attempt at upserting a batch of articles' cited spans: one read round
 * trip (which titles are already current), one embedding call for every
 * span in the batch, then one transaction: DELETE the articles' old rows
 * (incl. a renamed page's rows under its old title, via page_id), binary
 * COPY the new rows into a temp table, INSERT … ON CONFLICT from it. Same
 * contract and reasoning as attemptUpsertBatch above; the COPY replaces the
 * giant VALUES list because a span row carries ~1 KB (text + citations JSON
 * + a 516-byte vector) and this goes over a bandwidth-limited tunnel.
 */
async function attemptUpsertSpans(pool, articles, timings) {
  const client = await pool.connect();
  const onClientError = () => {};
  client.on('error', onClientError);
  const release = (err) => {
    client.removeListener('error', onClientError);
    client.release(err);
  };
  let inTransaction = false;
  try {
    const dbReadStart = performance.now();
    const stored = await readStoredVersions(client, articles);
    timings.readMs += performance.now() - dbReadStart;

    const keptIndexByTitle = new Map();
    articles.forEach((article, i) => {
      const kept = keptIndexByTitle.get(article.title);
      if (kept === undefined || !isOlderVersion(article, articles[kept])) keptIndexByTitle.set(article.title, i);
    });

    const results = new Array(articles.length);
    const targets = [];
    const pending = [];
    const toExtract = [];
    articles.forEach((article, i) => {
      const { title } = article;
      if (keptIndexByTitle.get(title) !== i || stored.isCurrent(article)) {
        results[i] = { title, spanCount: 0, unembeddedCount: 0, skipped: true };
        return;
      }
      toExtract.push(i);
    });
    // Articles that arrive already parsed (`extracted`, from the bundle
    // fetcher's spans files) skip this; the rest are parsed on worker threads
    // (spanWorkerPool.js) so parsing overlaps other batches' embedding and writes.
    const needParse = toExtract.filter((i) => !articles[i].extracted);
    const extractStart = performance.now();
    const parsed = await extractSpansParallel(needParse.map((i) => articles[i]), SPAN_OPTIONS);
    timings.extractMs = (timings.extractMs ?? 0) + (performance.now() - extractStart);
    const parsedByIndex = new Map(needParse.map((i, k) => [i, parsed[k]]));
    const extracted = toExtract.map((i) => articles[i].extracted ?? parsedByIndex.get(i));
    toExtract.forEach((i, j) => {
      const { title, pageId } = articles[i];
      if (extracted[j].error) {
        // Leave this article's stored rows alone and report it; the rest of the batch goes on.
        results[i] = { title, spanCount: 0, unembeddedCount: 0, skipped: true, failed: true, error: extracted[j].error };
        return;
      }
      const { spans, unembedded } = extracted[j];
      targets.push({ index: i, title, pageId: pageId ?? null });
      results[i] = { title, spanCount: spans.length, unembeddedCount: unembedded.length, skipped: false };
      if (spans.length > 0 || unembedded.length > 0) pending.push({ index: i, article: articles[i], spans, unembedded, vectors: [] });
    });

    const texts = pending.flatMap(({ article, spans }) => spans.map((s) => `${article.title} — ${s.section}: ${s.text}`));
    if (texts.length > 0) {
      const embedStart = performance.now();
      const vectors = await embedPassages(texts);
      timings.embedMs += performance.now() - embedStart;
      let offset = 0;
      for (const entry of pending) {
        entry.vectors = vectors.slice(offset, offset + entry.spans.length);
        offset += entry.spans.length;
      }
    }

    let dbWriteStart = 0;
    if (targets.length > 0) {
      dbWriteStart = performance.now();
      await client.query('BEGIN');
      inTransaction = true;

      // Parallel chunks can carry copies of the same page, so two batches can
      // reach this point with the same title (or page_id). Per-title/page
      // advisory locks, held to the end of the transaction and taken in sorted
      // order (no deadlocks between batches), serialize them; the re-read
      // under the lock then drops anything the other writer already stored,
      // so an older copy never undoes a newer one. The locks are one round
      // trip for the whole batch.
      await client.query('SELECT pg_advisory_xact_lock(k) FROM unnest($1::bigint[]) AS k', [lockKeysFor(targets)]);
      const locked = await readStoredVersions(client, targets.map((t) => articles[t.index]));
      for (let j = targets.length - 1; j >= 0; j--) {
        const target = targets[j];
        if (!locked.isCurrent(articles[target.index])) continue;
        results[target.index] = { title: target.title, spanCount: 0, unembeddedCount: 0, skipped: true };
        targets.splice(j, 1);
        const p = pending.findIndex((entry) => entry.index === target.index);
        if (p !== -1) pending.splice(p, 1);
      }
    }

    if (targets.length > 0) {

      const targetParams = [];
      const targetPlaceholders = targets.map(({ title, pageId }) => {
        const base = targetParams.length;
        targetParams.push(title, pageId);
        return `($${base + 1}::text, $${base + 2}::bigint)`;
      });
      for (const table of [SPANS_TABLE, UNEMBEDDED_TABLE]) {
        await client.query(
          `DELETE FROM ${table} e USING (VALUES ${targetPlaceholders.join(', ')}) AS t(title, page_id)
           WHERE e.title = t.title OR (e.page_id = t.page_id AND e.title != t.title)`,
          targetParams
        );
      }

      const rowsToCopy = [];
      const unembeddedRows = [];
      for (const { article, spans, unembedded, vectors } of pending) {
        const locator = (span) => [
          encodeText(article.title),
          toInt8OrNull(article.pageId),
          toInt8OrNull(article.versionIdentifier),
          encodeText(span.section),
          encodeText(span.kind),
          encodeInt4(span.unitIndex),
          encodeInt4(span.spanIndex),
          encodeText(span.text),
          encodeJsonb(span.citations),
        ];
        spans.forEach((span, index) => rowsToCopy.push([...locator(span), encodeHalfvec(vectors[index])]));
        for (const span of unembedded) unembeddedRows.push([...locator(span), encodeText(span.reason)]);
      }
      if (rowsToCopy.length > 0) {
        await client.query(
          `CREATE TEMP TABLE spans_in (title text, page_id bigint, version_identifier bigint, section text, kind text,
             unit_index int, span_index int, span_text text, citations jsonb, embedding halfvec(${ARCTIC_DIMS})) ON COMMIT DROP`
        );
        await streamPipeline(
          Readable.from([binaryCopyRows(rowsToCopy)]),
          client.query(copyStreams.from(`COPY spans_in (${SPAN_COLUMNS.join(', ')}) FROM STDIN (FORMAT binary)`))
        );
        // ON CONFLICT: the same title written by two chunks at once (duplicate
        // copies of a title can land in different chunks) — the second write
        // overwrites instead of failing on the unique key.
        await client.query(
          `INSERT INTO ${SPANS_TABLE} (${SPAN_COLUMNS.join(', ')})
           SELECT ${SPAN_COLUMNS.join(', ')} FROM spans_in
           ON CONFLICT (title, kind, unit_index, span_index) DO UPDATE SET
             page_id = EXCLUDED.page_id, version_identifier = EXCLUDED.version_identifier, section = EXCLUDED.section,
             span_text = EXCLUDED.span_text, citations = EXCLUDED.citations, embedding = EXCLUDED.embedding, updated_at = now()`
        );
      }
      if (unembeddedRows.length > 0) {
        await client.query(
          `CREATE TEMP TABLE unembedded_in (title text, page_id bigint, version_identifier bigint, section text, kind text,
             unit_index int, span_index int, span_text text, citations jsonb, reason text) ON COMMIT DROP`
        );
        await streamPipeline(
          Readable.from([binaryCopyRows(unembeddedRows)]),
          client.query(copyStreams.from(`COPY unembedded_in (${UNEMBEDDED_COLUMNS.join(', ')}) FROM STDIN (FORMAT binary)`))
        );
        await client.query(
          `INSERT INTO ${UNEMBEDDED_TABLE} (${UNEMBEDDED_COLUMNS.join(', ')})
           SELECT ${UNEMBEDDED_COLUMNS.join(', ')} FROM unembedded_in
           ON CONFLICT (title, kind, unit_index, span_index) DO UPDATE SET
             page_id = EXCLUDED.page_id, version_identifier = EXCLUDED.version_identifier, section = EXCLUDED.section,
             span_text = EXCLUDED.span_text, citations = EXCLUDED.citations, reason = EXCLUDED.reason, updated_at = now()`
        );
      }
    }
    if (inTransaction) {
      await client.query('COMMIT');
      inTransaction = false;
      timings.writeMs += performance.now() - dbWriteStart;
    }

    release();
    return results;
  } catch (error) {
    if (inTransaction) await client.query('ROLLBACK').catch(() => {});
    release(error);
    throw error;
  }
}

/**
 * Embeds and upserts many articles' cited spans. Replaces all of each
 * article's existing rows (so a shrinking article leaves nothing stale),
 * skips articles whose version_identifier is already stored, and retries
 * connection failures forever with capped backoff — the same contract as
 * upsertArticlesBatch, which see. The whole write is one transaction, so a
 * retried attempt never finds half a batch already committed.
 *
 * @param {Array<{title: string, html?: string, extracted?: {spans: Array, unembedded: Array}|{error: string}, versionIdentifier: *, pageId: *}>} articles - `html` is article_body.html; or `extracted`, spans already parsed (bundle spans files)
 * @param {{readMs: number, embedMs: number, writeMs: number}} [timings]
 * @returns {Promise<Array<{title: string, spanCount: number, unembeddedCount: number, skipped: boolean}>>} one result per input article, same order; spanCount = embedded spans, unembeddedCount = spans stored in UNEMBEDDED_TABLE
 */
export async function upsertSpansBatch(articles, timings = { readMs: 0, embedMs: 0, writeMs: 0 }) {
  if (articles.length === 0) return [];
  const pool = getPool();
  if (!pool) throw new Error('DATABASE_URL is not set; cannot write to the wiki citation span index.');

  let attempt = 0;
  let otherAttempts = 0;
  while (true) {
    attempt++;
    try {
      return await attemptUpsertSpans(pool, articles, timings);
    } catch (error) {
      const connectionProblem = isRetryableConnectionError(error) || error.code === '40P01'; // deadlock_detected: just retry
      if (!connectionProblem) {
        otherAttempts++;
        if (otherAttempts >= OTHER_ERROR_MAX_ATTEMPTS) {
          error.message = `${error.message} (gave up after ${otherAttempts} attempts)`;
          throw error;
        }
      }
      const delayMs = Math.min(DB_RETRY_BASE_DELAY_MS * 2 ** (attempt - 1), DB_RETRY_MAX_DELAY_MS);
      logConnectionWarning(
        connectionProblem
          ? `⚠ connection lost (attempt ${attempt}) — ${describeError(error)}, retrying in ${(delayMs / 1000).toFixed(0)}s`
          : `⚠ batch failed (attempt ${otherAttempts}/${OTHER_ERROR_MAX_ATTEMPTS}) — ${describeError(error).split('\n')[0]}, retrying in ${(delayMs / 1000).toFixed(0)}s`
      );
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
}

/** Single-article wrapper around upsertSpansBatch (a batch of one). */
export async function upsertArticleSpans(article) {
  const [result] = await upsertSpansBatch([article]);
  return result;
}
