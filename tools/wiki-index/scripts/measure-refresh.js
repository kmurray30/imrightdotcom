#!/usr/bin/env node
/**
 * One-off measurement for sizing a job that keeps the span index fresh.
 * Writes nothing; prints what it finds as it goes. Run it where Wikipedia is
 * reachable (e.g. a temporary Railway service).
 *
 *   1. Wikimedia's own daily/monthly counts of distinct edited articles.
 *   2. Distinct articles edited in the last 1, 7 and 30 days, counted from
 *      recent changes (only each page's latest revision, so one row per page).
 *   3. For a random sample of the articles edited in each window: the
 *      article's revision at the window's start vs its latest revision, both
 *      run through the index's span extractor, to count how many embedded
 *      spans actually changed (new or edited text = would be re-embedded).
 *   4. Embedding cost on this machine: CPU seconds per span for the index's
 *      model at a few settings, and how close the quantized model's vectors
 *      are to the full-precision ones.
 *
 *   node tools/wiki-index/scripts/measure-refresh.js [--sample 200] [--embed 1500] [--rc-minutes 40]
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
const SAMPLE = option('sample', 200);
const EMBED_TEXTS = option('embed', 1500);
const RC_MINUTES = option('rc-minutes', 40);
const WINDOWS = [1, 7, 30];
const FETCH_CONCURRENCY = 4;

const API = 'https://en.wikipedia.org/w/api.php';
const REST = 'https://en.wikipedia.org/w/rest.php/v1';
const METRICS = 'https://wikimedia.org/api/rest_v1/metrics';
const HEADERS = { 'User-Agent': 'span-index-refresh-measure/1.0 (one-off measurement script)', 'Api-User-Agent': 'span-index-refresh-measure/1.0' };
const DAY_MS = 86_400_000;
const startedAt = Date.now();

const log = (...parts) => console.log(`[measure ${((Date.now() - startedAt) / 1000).toFixed(0).padStart(5)}s]`, ...parts);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const ymd = (date) => date.toISOString().slice(0, 10).replaceAll('-', '');
const round = (value, digits = 1) => Number(value.toFixed(digits));

async function fetchWithRetry(url, { json = true, attempts = 5 } = {}) {
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(60_000) });
      if (response.status === 404) return null;
      if (response.ok) {
        if (!json) return await response.text();
        const body = await response.json();
        if (body?.error?.code === 'maxlag') throw new Error('maxlag');
        if (body?.error) throw new Error(`API error ${body.error.code}: ${body.error.info}`);
        return body;
      }
      if (attempt >= attempts || (response.status < 500 && response.status !== 429)) {
        throw new Error(`HTTP ${response.status} for ${url}`);
      }
    } catch (error) {
      if (attempt >= attempts) throw error;
    }
    await sleep(1000 * 2 ** attempt);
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

// ---------------------------------------------------------------- 1. Wikimedia's counts

async function wikimediaCounts() {
  const now = new Date();
  const dailyFrom = ymd(new Date(now - 120 * DAY_MS));
  const monthlyFrom = ymd(new Date(now - 400 * DAY_MS));
  const to = ymd(now);
  const results = (body) => body?.items?.[0]?.results ?? [];
  const [edited, created, monthly] = await Promise.all([
    fetchWithRetry(`${METRICS}/edited-pages/aggregate/en.wikipedia.org/all-editor-types/content/all-activity-levels/daily/${dailyFrom}/${to}`),
    fetchWithRetry(`${METRICS}/edited-pages/new/en.wikipedia.org/all-editor-types/content/daily/${dailyFrom}/${to}`),
    fetchWithRetry(`${METRICS}/edited-pages/aggregate/en.wikipedia.org/all-editor-types/content/all-activity-levels/monthly/${monthlyFrom}/${to}`),
  ]);
  const daily = results(edited).slice(-30);
  const dailyNew = results(created).slice(-30);
  const months = results(monthly).slice(-6);
  log(`Wikimedia daily distinct edited articles, last ${daily.length} days available (${daily[0]?.timestamp?.slice(0, 10)} … ${daily.at(-1)?.timestamp?.slice(0, 10)}):`,
    JSON.stringify(stats(daily.map((r) => r.edited_pages))));
  log('Wikimedia daily new articles:', JSON.stringify(stats(dailyNew.map((r) => r.new_pages))));
  for (const month of months) log(`Wikimedia distinct edited articles in month ${month.timestamp.slice(0, 7)}: ${month.edited_pages}`);
}

// ---------------------------------------------------------------- 2. Recent changes

/** Keeps a uniform random sample of at most `size` of the items offered to it. */
function reservoir(size) {
  const items = [];
  let seen = 0;
  return {
    offer(item) {
      seen++;
      if (items.length < size) items.push(item);
      else {
        const j = Math.floor(Math.random() * seen);
        if (j < size) items[j] = item;
      }
    },
    items,
  };
}

async function recentChanges() {
  const now = Date.now();
  const longest = Math.max(...WINDOWS);
  const counts = Object.fromEntries(WINDOWS.map((days) => [days, 0]));
  const created = Object.fromEntries(WINDOWS.map((days) => [days, 0]));
  const samples = Object.fromEntries(WINDOWS.map((days) => [days, reservoir(SAMPLE)]));
  const params = new URLSearchParams({
    action: 'query', list: 'recentchanges', rcnamespace: '0', rctype: 'edit|new', rctoponly: '1',
    rcprop: 'title|ids|timestamp', rclimit: 'max', rcend: new Date(now - longest * DAY_MS).toISOString(),
    format: 'json', formatversion: '2', maxlag: '5',
  });
  let requests = 0;
  let oldestSeen = null;
  let complete = false;
  while (Date.now() - startedAt < RC_MINUTES * 60_000) {
    const body = await fetchWithRetry(`${API}?${params}`);
    requests++;
    for (const change of body.query.recentchanges) {
      const ageDays = (now - Date.parse(change.timestamp)) / DAY_MS;
      oldestSeen = change.timestamp;
      for (const days of WINDOWS) {
        if (ageDays > days) continue;
        counts[days]++;
        if (change.type === 'new') created[days]++;
        samples[days].offer({ title: change.title, pageId: change.pageid, revId: change.revid });
      }
    }
    if (requests % 100 === 0) log(`  recent changes: ${requests} requests, back to ${oldestSeen}, ${counts[longest]} pages`);
    if (!body.continue) {
      complete = true;
      break;
    }
    params.set('rccontinue', body.continue.rccontinue);
  }
  const reachedDays = oldestSeen ? (now - Date.parse(oldestSeen)) / DAY_MS : 0;
  log(`Recent changes: ${requests} requests; ${complete ? 'complete' : `stopped at the time limit, back ${round(reachedDays, 2)} days`}.`);
  for (const days of WINDOWS) {
    const covered = complete || reachedDays >= days;
    log(`Distinct articles edited in the last ${days} day(s): ${counts[days]}${covered ? '' : ' (PARTIAL: window not fully read)'}; created in it: ${created[days]}`);
  }
  return { samples, counts, complete, reachedDays };
}

// ---------------------------------------------------------------- 3. Span changes

async function revisionHtml(revId) {
  return fetchWithRetry(`${REST}/revision/${revId}/html`, { json: false });
}

/** The page's revision at `isoTime` (the latest one at or before it), or null if the page didn't exist yet. */
async function revisionAt(pageId, isoTime) {
  const params = new URLSearchParams({
    action: 'query', prop: 'revisions', pageids: String(pageId), rvlimit: '1', rvstart: isoTime, rvdir: 'older',
    rvprop: 'ids|timestamp', format: 'json', formatversion: '2', maxlag: '5',
  });
  const body = await fetchWithRetry(`${API}?${params}`);
  return body.query?.pages?.[0]?.revisions?.[0]?.revid ?? null;
}

function embedTexts(title, html) {
  const cpu = process.cpuUsage();
  const { spans, unembedded } = extractSpans(html ?? '', SPAN_OPTIONS);
  const { user, system } = process.cpuUsage(cpu);
  return { texts: spans.map((s) => `${title} — ${s.section}: ${s.text}`), unembedded: unembedded.length, cpuMs: (user + system) / 1000 };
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

async function spanChanges(days, sample, collected) {
  const windowStart = new Date(Date.now() - days * DAY_MS).toISOString();
  let failures = 0;
  const rows = (await mapLimit(sample, FETCH_CONCURRENCY, async ({ title, pageId, revId }) => {
    try {
      const fetchStart = performance.now();
      const oldRevId = await revisionAt(pageId, windowStart);
      const [oldHtml, newHtml] = await Promise.all([oldRevId ? revisionHtml(oldRevId) : null, revisionHtml(revId)]);
      const fetchMs = performance.now() - fetchStart;
      if (newHtml == null) return null; // deleted since it was listed
      const before = oldHtml == null ? { texts: [] } : embedTexts(title, oldHtml);
      const after = embedTexts(title, newHtml);
      if (collected.length < EMBED_TEXTS * 2) collected.push(...after.texts.slice(0, 20));
      return {
        title, isNew: oldRevId == null, before: before.texts.length, after: after.texts.length,
        ...diff(before.texts, after.texts), htmlKb: newHtml.length / 1024, extractCpuMs: after.cpuMs, fetchMs,
      };
    } catch (error) {
      failures++;
      if (failures <= 5) log(`  failed on "${title}": ${error.message}`);
      return null;
    }
  })).filter(Boolean);

  const withSpans = rows.filter((r) => r.before > 0 || r.after > 0);
  log(`Span changes over ${days} day(s), ${rows.length} sampled articles (${failures} failed):`);
  log(`  created in the window: ${rows.filter((r) => r.isNew).length}; with any embedded span (before or after): ${withSpans.length} (${round((100 * withSpans.length) / Math.max(1, rows.length))}%)`);
  log(`  embedded spans per article after:`, JSON.stringify(stats(rows.map((r) => r.after))));
  log(`  spans to embed per edited article (new or changed text):`, JSON.stringify(stats(rows.map((r) => r.added))));
  log(`  spans to delete per edited article:`, JSON.stringify(stats(rows.map((r) => r.removed))));
  log(`  edited articles needing no embedding at all: ${rows.filter((r) => r.added === 0).length}`);
  log(`  HTML size (KB):`, JSON.stringify(stats(rows.map((r) => Math.round(r.htmlKb)))));
  log(`  extraction CPU ms per article:`, JSON.stringify(stats(rows.map((r) => Math.round(r.extractCpuMs)))));
  log(`  fetch wall ms per article (both revisions):`, JSON.stringify(stats(rows.map((r) => Math.round(r.fetchMs)))));
  const top = [...rows].sort((a, b) => b.added - a.added).slice(0, 5);
  log(`  biggest:`, top.map((r) => `${r.title} (+${r.added}/-${r.removed}${r.isNew ? ', new' : ''})`).join('; '));
  return rows;
}

async function inIndexShare(rows) {
  const pool = getPool();
  if (!pool || rows.length === 0) return;
  const titles = [...new Set(rows.map((r) => r.title))];
  const { rows: found } = await pool.query('SELECT DISTINCT title FROM wiki_citation_spans WHERE title = ANY($1::text[])', [titles]);
  log(`Sampled edited articles already in the span index: ${found.length} of ${titles.length} (${round((100 * found.length) / titles.length)}%)`);
  await pool.end();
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

async function embeddingCost(texts) {
  if (texts.length === 0) return log('No span texts collected; skipping the embedding benchmark.');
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
  try {
    await wikimediaCounts();
  } catch (error) {
    log(`Wikimedia counts failed: ${error.message}`);
  }
  const { samples } = await recentChanges();
  const collected = [];
  const allRows = [];
  for (const days of WINDOWS) allRows.push(...(await spanChanges(days, samples[days].items, collected)));
  try {
    await inIndexShare(allRows);
  } catch (error) {
    log(`Index lookup failed: ${error.message}`);
  }
  await embeddingCost(collected);
  log('Done.');
}

main().then(
  () => process.exit(0),
  (error) => {
    log(`FAILED: ${error.stack}`);
    process.exit(1);
  }
);
