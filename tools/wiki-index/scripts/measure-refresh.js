#!/usr/bin/env node
/**
 * One-off measurement for sizing a job that keeps the span index fresh.
 * Writes nothing; prints what it finds as it goes. Run it where Wikipedia is
 * reachable (e.g. a temporary Railway service).
 *
 *   1. Wikimedia's own daily/monthly counts of edits and of distinct edited
 *      articles (these lag by a few weeks).
 *   2. For each window (1, 7, 15, 30 days): a random sample of the article edits
 *      made in it (the latest edit before a random moment). Each sampled
 *      article's revision at the window's start and its latest revision go
 *      through the index's span extractor, to count how many embedded spans
 *      actually changed (new or edited text = would be re-embedded). An
 *      article edited k times in the window is k times as likely to be
 *      sampled, so every figure weights it by 1/k: the results are per
 *      distinct article, and edits × mean(1/k) estimates how many distinct
 *      articles the window holds.
 *   3. Embedding cost on this machine: CPU seconds per span for the index's
 *      model at a few settings, and how close the quantized model's vectors
 *      are to the full-precision ones.
 *
 * Measured on Railway, 2026-12-15 (50 sampled edits per window):
 *   - ~87k distinct articles edited a day (Wikimedia, Nov 2026; median 80k,
 *     max 153k), 129k edits a day, 537 new articles; 1.67M distinct a month.
 *   - Spans to re-embed per edited article: 0.3 over 1 day (79% need none),
 *     1.3 over 30 days (69% need none). 86% of edited articles are indexed.
 *   - Extraction: 0.1–0.2 CPU s per article. Embedding (fp32, 2 threads,
 *     batch 32): 0.16 CPU s per span; ORT's default thread count burns 4×
 *     that. q8: 0.10 CPU s per span, cosine to fp32 0.987 (min 0.948).
 *   - With a User-Agent carrying no contact details, Wikipedia treated this
 *     script as anonymous: ~10 requests a minute in all (~2 article
 *     downloads a minute). Wikimedia's published limits (2026) give 200 a
 *     minute to a User-Agent with contact details (an email or full URL),
 *     and exempt logged-in bot accounts. Set WIKIMEDIA_USER_AGENT to one.
 *
 *   node tools/wiki-index/scripts/measure-refresh.js [--sample 50] [--embed 1500] [--windows 1,7,15,30]
 */
import os from 'os';
import { extractSpans } from '../spanExtractor.js';
import { SPAN_OPTIONS } from '../embeddingIndex.js';
import { ARCTIC_MODEL, ARCTIC_DIMS } from '../../../pipeline/stages/wiki_searcher/arcticEmbeddings.js';
import { loadExtractor, embedSorted } from '../../../pipeline/stages/wiki_searcher/textEmbeddings.js';
import { getPool } from '../../../server/db/pool.js';

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i === -1 ? fallback : Number(args[i + 1]);
};
const SAMPLE = option('sample', 50);
const EMBED_TEXTS = option('embed', 1500);
const WINDOWS = (args.includes('--windows') ? args[args.indexOf('--windows') + 1] : '1,7,15,30').split(',').map(Number);
const FETCH_CONCURRENCY = 3; // Wikimedia asks for at most 3 requests in flight

const API = 'https://en.wikipedia.org/w/api.php';
const REST = 'https://en.wikipedia.org/w/rest.php/v1';
const METRICS = 'https://wikimedia.org/api/rest_v1/metrics';
// Wikimedia rate-limits by how a client identifies itself: give a User-Agent
// with contact details, e.g. "name/1.0 (https://example.org/; me@example.org)".
const USER_AGENT = process.env.WIKIMEDIA_USER_AGENT || 'span-index-refresh-measure/1.0 (one-off measurement script)';
const HEADERS = { 'User-Agent': USER_AGENT, 'Api-User-Agent': USER_AGENT };
const DAY_MS = 86_400_000;
const startedAt = Date.now();

const log = (...parts) => console.log(`[measure ${((Date.now() - startedAt) / 1000).toFixed(0).padStart(5)}s]`, ...parts);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const ymd = (date) => date.toISOString().slice(0, 10).replaceAll('-', '');
const round = (value, digits = 1) => Number(value.toFixed(digits));

// Wikimedia limits each client per minute across all its API requests (200
// a minute for a User-Agent with contact details), so every request goes
// through one shared throttle: starts at least `gapMs` apart (320 ms ≈ 187 a
// minute), a 429 pauses everything for its Retry-After and widens the gap,
// successes narrow it back. Counts are kept per kind ('api', 'html-latest',
// 'html-old') for the summary.
const MIN_GAP_MS = 320;
const throttle = { nextSlot: 0, gapMs: MIN_GAP_MS };
const counts = {};
function throttleSummary() {
  const elapsedMin = (Date.now() - startedAt) / 60_000;
  const total = Object.values(counts).reduce((sum, c) => sum + c.ok, 0);
  return `${round(total / elapsedMin)} ok requests/min overall, gap now ${throttle.gapMs} ms; ` +
    Object.entries(counts).map(([kind, c]) => `${kind}: ${c.ok} ok, ${c.limited} rate-limited`).join('; ');
}

async function fetchWithRetry(url, { json = true, attempts = 10, kind = 'api' } = {}) {
  const c = (counts[kind] ??= { ok: 0, limited: 0 });
  for (let attempt = 1; ; attempt++) {
    const wait = throttle.nextSlot - Date.now();
    throttle.nextSlot = Math.max(Date.now(), throttle.nextSlot) + throttle.gapMs;
    if (wait > 0) await sleep(wait);
    let retryAfterS = 2 ** Math.min(attempt, 5);
    try {
      const response = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(60_000) });
      if (response.status === 404) return null;
      if (response.ok) {
        c.ok++;
        throttle.gapMs = Math.max(MIN_GAP_MS, Math.round(throttle.gapMs * 0.97));
        if (!json) return await response.text();
        const body = await response.json();
        if (body?.error?.code === 'maxlag') throw new Error('maxlag');
        if (body?.error) throw new Error(`API error ${body.error.code}: ${body.error.info}`);
        return body;
      }
      if (response.status === 429) {
        retryAfterS = Number(response.headers.get('retry-after')) || 30;
        throttle.gapMs = Math.min(Math.round(throttle.gapMs * 1.5), 10_000);
        throttle.nextSlot = Date.now() + retryAfterS * 1000;
        if (++c.limited % 10 === 1) log(`  ${kind} rate-limited (${c.limited} so far): Retry-After ${retryAfterS} s, then one request per ${throttle.gapMs} ms`);
      }
      if (attempt >= attempts || (response.status < 500 && response.status !== 429)) {
        throw new Error(`HTTP ${response.status} for ${url}`);
      }
    } catch (error) {
      if (attempt >= attempts) throw error;
    }
    await sleep(retryAfterS * 1000);
  }
}

function stats(values) {
  if (values.length === 0) return { n: 0 };
  const sorted = [...values].sort((a, b) => a - b);
  const mean = values.reduce((sum, v) => sum + v, 0) / values.length;
  const variance = values.reduce((sum, v) => sum + (v - mean) ** 2, 0) / Math.max(1, values.length - 1);
  const at = (p) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
  return {
    n: values.length,
    mean: round(mean, 2),
    stderr: round(Math.sqrt(variance / values.length), 2),
    median: at(0.5),
    p90: at(0.9),
    max: sorted[sorted.length - 1],
  };
}

/** Runs `fn` over `items` with at most `limit` in flight; results in input order. */
async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  }));
  return results;
}

/** Weighted mean and its standard error (ratio estimator), plus the unweighted spread. */
function weighted(values, weights) {
  if (values.length === 0) return { n: 0 };
  const total = weights.reduce((sum, w) => sum + w, 0);
  const mean = values.reduce((sum, v, i) => sum + v * weights[i], 0) / total;
  const variance = values.reduce((sum, v, i) => sum + (weights[i] * (v - mean)) ** 2, 0) / total ** 2;
  const { median, p90, max } = stats(values);
  return { n: values.length, mean: round(mean, 2), stderr: round(Math.sqrt(variance), 2), median, p90, max };
}

// ---------------------------------------------------------------- 1. Wikimedia's counts

async function wikimediaCounts() {
  const now = new Date();
  const dailyFrom = ymd(new Date(now - 120 * DAY_MS));
  const monthlyFrom = ymd(new Date(now - 400 * DAY_MS));
  const to = ymd(now);
  const results = (body) => body?.items?.[0]?.results ?? [];
  const [edited, created, edits, monthly] = await Promise.all([
    fetchWithRetry(`${METRICS}/edited-pages/aggregate/en.wikipedia.org/all-editor-types/content/all-activity-levels/daily/${dailyFrom}/${to}`),
    fetchWithRetry(`${METRICS}/edited-pages/new/en.wikipedia.org/all-editor-types/content/daily/${dailyFrom}/${to}`),
    fetchWithRetry(`${METRICS}/edits/aggregate/en.wikipedia.org/all-editor-types/content/daily/${dailyFrom}/${to}`),
    fetchWithRetry(`${METRICS}/edited-pages/aggregate/en.wikipedia.org/all-editor-types/content/all-activity-levels/monthly/${monthlyFrom}/${to}`),
  ]);
  const daily = results(edited).slice(-30);
  const dailyEdits = results(edits).slice(-30);
  log(`Wikimedia daily distinct edited articles, last ${daily.length} days available (${daily[0]?.timestamp?.slice(0, 10)} … ${daily.at(-1)?.timestamp?.slice(0, 10)}):`,
    JSON.stringify(stats(daily.map((r) => r.edited_pages))));
  log('Wikimedia daily article edits:', JSON.stringify(stats(dailyEdits.map((r) => r.edits))));
  log('Wikimedia daily new articles:', JSON.stringify(stats(results(created).slice(-30).map((r) => r.new_pages))));
  for (const month of results(monthly).slice(-6)) log(`Wikimedia distinct edited articles in month ${month.timestamp.slice(0, 7)}: ${month.edited_pages}`);
  return { editsPerDay: stats(dailyEdits.map((r) => r.edits)).mean };
}

// ---------------------------------------------------------------- 2. Span changes

async function api(params) {
  return fetchWithRetry(`${API}?${new URLSearchParams({ ...params, format: 'json', formatversion: '2', maxlag: '5' })}`);
}

/** The latest article edit at or before `time`: a random edit when `time` is random. */
async function editAt(time) {
  const body = await api({
    action: 'query', list: 'recentchanges', rcnamespace: '0', rctype: 'edit|new', rcprop: 'title|ids|timestamp',
    rclimit: '1', rcstart: time.toISOString(),
  });
  const change = body.query.recentchanges[0];
  return change ? { title: change.title, pageId: change.pageid } : null;
}

/** The page's latest revision, how many edits it got since `windowStart`, and its revision at `windowStart` (null if it didn't exist yet). */
async function revisions(pageId, windowStart) {
  const query = (extra) => api({ action: 'query', prop: 'revisions', pageids: String(pageId), rvprop: 'ids|timestamp', ...extra });
  const page = (await query({ rvlimit: 'max' })).query?.pages?.[0];
  if (!page || page.missing || !page.revisions?.length) return null;
  const inWindow = page.revisions.filter((r) => r.timestamp >= windowStart);
  let old = page.revisions.find((r) => r.timestamp < windowStart)?.revid ?? null;
  // More edits in the window than one response holds (rare): ask for the one before it directly.
  if (old == null && inWindow.length === page.revisions.length && page.revisions.length >= 500) {
    old = (await query({ rvlimit: '1', rvstart: windowStart, rvdir: 'older' })).query?.pages?.[0]?.revisions?.[0]?.revid ?? null;
  }
  return { title: page.title, latest: page.revisions[0].revid, edits: Math.max(1, inWindow.length), old };
}

async function revisionHtml(revId, kind) {
  return fetchWithRetry(`${REST}/revision/${revId}/html`, { json: false, kind });
}

function embedTexts(title, html) {
  const cpu = process.cpuUsage();
  const { spans } = extractSpans(html ?? '', SPAN_OPTIONS);
  const { user, system } = process.cpuUsage(cpu);
  return { texts: spans.map((s) => `${title} — ${s.section}: ${s.text}`), cpuMs: (user + system) / 1000 };
}

/** How many of `after` aren't in `before` (as a multiset), and the reverse. */
function diff(before, after) {
  const remaining = new Map();
  for (const text of before) remaining.set(text, (remaining.get(text) ?? 0) + 1);
  let added = 0;
  for (const text of after) {
    const left = remaining.get(text) ?? 0;
    if (left > 0) remaining.set(text, left - 1);
    else added++;
  }
  let removed = 0;
  for (const left of remaining.values()) removed += left;
  return { added, removed };
}

async function spanChanges(days, editsPerDay) {
  const now = Date.now();
  const windowStart = new Date(now - days * DAY_MS).toISOString();
  const times = Array.from({ length: SAMPLE }, () => new Date(now - Math.random() * days * DAY_MS));
  let failures = 0;
  const rows = (await mapLimit(times, FETCH_CONCURRENCY, async (time) => {
    try {
      const edit = await editAt(time);
      if (!edit) return null;
      const revs = await revisions(edit.pageId, windowStart);
      if (!revs) return null; // deleted since
      const fetchStart = performance.now();
      const [oldHtml, newHtml] = await Promise.all([revs.old ? revisionHtml(revs.old, 'html-old') : null, revisionHtml(revs.latest, 'html-latest')]);
      const fetchMs = performance.now() - fetchStart;
      if (newHtml == null) return null;
      const before = oldHtml == null ? { texts: [] } : embedTexts(revs.title, oldHtml);
      const after = embedTexts(revs.title, newHtml);
      return {
        title: revs.title, weight: 1 / revs.edits, edits: revs.edits, isNew: revs.old == null,
        before: before.texts.length, after: after.texts.length, ...diff(before.texts, after.texts),
        htmlKb: newHtml.length / 1024, extractCpuMs: after.cpuMs, fetchMs,
      };
    } catch (error) {
      failures++;
      if (failures <= 5) log(`  failed: ${error.message}`);
      return null;
    }
  })).filter(Boolean);

  const w = rows.map((r) => r.weight);
  const share = (test) => round((100 * rows.reduce((sum, r) => sum + (test(r) ? r.weight : 0), 0)) / w.reduce((a, b) => a + b, 0));
  const meanWeight = w.reduce((a, b) => a + b, 0) / Math.max(1, rows.length);
  log(`Over the last ${days} day(s): ${rows.length} sampled edits (${failures} failed). Per distinct edited article (weighted by 1/edits):`);
  log(`  edits per article in the window (unweighted):`, JSON.stringify(stats(rows.map((r) => r.edits))));
  if (editsPerDay) log(`  → estimated distinct articles edited in ${days} day(s): ${Math.round(days * editsPerDay * meanWeight)} (${days} × ${Math.round(editsPerDay)} edits/day × mean 1/edits ${round(meanWeight, 3)})`);
  log(`  created in the window: ${share((r) => r.isNew)}%; with any embedded span before or after: ${share((r) => r.before > 0 || r.after > 0)}%; needing no embedding: ${share((r) => r.added === 0)}%`);
  log(`  embedded spans per article now:`, JSON.stringify(weighted(rows.map((r) => r.after), w)));
  log(`  spans to embed per article (new or changed text):`, JSON.stringify(weighted(rows.map((r) => r.added), w)));
  log(`  spans to delete per article:`, JSON.stringify(weighted(rows.map((r) => r.removed), w)));
  log(`  HTML size KB:`, JSON.stringify(weighted(rows.map((r) => Math.round(r.htmlKb)), w)));
  log(`  extraction CPU ms per article:`, JSON.stringify(weighted(rows.map((r) => Math.round(r.extractCpuMs)), w)));
  log(`  fetch wall ms per article (both revisions):`, JSON.stringify(weighted(rows.map((r) => Math.round(r.fetchMs)), w)));
  log(`  requests so far: ${throttleSummary()}`);
  const top = [...rows].sort((a, b) => b.added - a.added).slice(0, 5);
  log(`  biggest:`, top.map((r) => `${r.title} (+${r.added}/-${r.removed}, ${r.edits} edits${r.isNew ? ', new' : ''})`).join('; '));
  return rows;
}

async function inIndexShare(rows) {
  const pool = getPool();
  if (!pool || rows.length === 0) return;
  // (the pool stays open: main ends the process)
  const { rows: found } = await pool.query('SELECT DISTINCT title FROM wiki_citation_spans WHERE title = ANY($1::text[])', [[...new Set(rows.map((r) => r.title))]]);
  const indexed = new Set(found.map((r) => r.title));
  const total = rows.reduce((sum, r) => sum + r.weight, 0);
  const inIndex = rows.reduce((sum, r) => sum + (indexed.has(r.title) ? r.weight : 0), 0);
  log(`Sampled edited articles (all windows, weighted) already in the span index: ${round((100 * inIndex) / total)}%`);
}

// ---------------------------------------------------------------- 4. Embedding cost

function truncate(vector) {
  const out = new Float32Array(ARCTIC_DIMS);
  let norm = 0;
  for (let i = 0; i < ARCTIC_DIMS; i++) norm += vector[i] * vector[i];
  norm = Math.sqrt(norm) || 1;
  for (let i = 0; i < ARCTIC_DIMS; i++) out[i] = vector[i] / norm;
  return out;
}

async function benchmark(texts, { dtype, threads, batchSize }) {
  if (threads) process.env.EMBED_THREADS = String(threads);
  else delete process.env.EMBED_THREADS;
  const extractor = await loadExtractor('cpu', dtype, ARCTIC_MODEL);
  await embedSorted(extractor, texts.slice(0, 16), batchSize, 'cls'); // warm-up, not timed
  const cpu = process.cpuUsage();
  const wallStart = performance.now();
  const vectors = (await embedSorted(extractor, texts, batchSize, 'cls')).map(truncate);
  const wallS = (performance.now() - wallStart) / 1000;
  const { user, system } = process.cpuUsage(cpu);
  const cpuS = (user + system) / 1e6;
  log(`Embedding ${texts.length} spans, ${dtype}, threads ${threads || 'default'}, batch ${batchSize}: ${round(wallS)} s wall, ${round(cpuS)} CPU s ` +
    `→ ${round(texts.length / wallS)} spans/s, ${round((1000 * cpuS) / texts.length, 1)} CPU s per 1000 spans; RSS ${Math.round(process.memoryUsage().rss / 2 ** 20)} MB`);
  await extractor.dispose?.();
  return vectors;
}

/** Real embedded span texts from the index, in the form they were embedded. */
async function indexedSpanTexts() {
  const pool = getPool();
  if (!pool) return [];
  const { rows } = await pool.query(
    `SELECT title, section, span_text FROM wiki_citation_spans TABLESAMPLE SYSTEM (0.01) LIMIT ${Number(EMBED_TEXTS)}`
  );
  return rows.map((r) => `${r.title} — ${r.section}: ${r.span_text}`);
}

async function embeddingCost(texts) {
  if (texts.length === 0) return log('No span texts; skipping the embedding benchmark.');
  const sample = texts.sort(() => Math.random() - 0.5).slice(0, EMBED_TEXTS);
  const mean = sample.reduce((sum, t) => sum + t.length, 0) / sample.length;
  log(`Embedding benchmark on ${sample.length} real span texts (mean ${Math.round(mean)} chars); ${os.availableParallelism()} CPUs visible.`);
  const full = await benchmark(sample, { dtype: 'fp32', threads: 0, batchSize: 8 });
  await benchmark(sample, { dtype: 'fp32', threads: 2, batchSize: 32 });
  const quantized = await benchmark(sample, { dtype: 'q8', threads: 2, batchSize: 32 });
  const cosines = full.map((a, i) => a.reduce((sum, v, d) => sum + v * quantized[i][d], 0));
  log('Cosine similarity, q8 vs fp32 vectors of the same span:', JSON.stringify(stats(cosines.map((c) => round(c, 4)))),
    `min ${round(Math.min(...cosines), 4)}`);
}

// ---------------------------------------------------------------- main

async function main() {
  log(`Start. sample ${SAMPLE} per window, windows ${WINDOWS.join('/')} days, ${os.availableParallelism()} CPUs, ${Math.round(os.totalmem() / 2 ** 30)} GB RAM visible.`);
  let editsPerDay = null;
  try {
    ({ editsPerDay } = await wikimediaCounts());
  } catch (error) {
    log(`Wikimedia counts failed: ${error.message}`);
  }
  try {
    await embeddingCost(await indexedSpanTexts());
  } catch (error) {
    log(`Embedding benchmark failed: ${error.stack}`);
  }
  const allRows = [];
  for (const days of WINDOWS) {
    allRows.push(...(await spanChanges(days, editsPerDay)));
    try {
      await inIndexShare(allRows);
    } catch (error) {
      log(`Index lookup failed: ${error.message}`);
    }
  }
  log('Done.');
}

main().then(
  () => process.exit(0),
  (error) => {
    log(`FAILED: ${error.stack}`);
    process.exit(1);
  }
);
