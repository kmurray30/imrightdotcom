#!/usr/bin/env node
/**
 * Runs the Wikipedia refresher (server/wiki-refresh/refresher.js) for a set
 * time outside the web server, then checks what it wrote: a way to try it
 * on Railway against the real database before the live server runs it.
 * It writes for real; what it refreshes stays refreshed, and the live
 * server picks it up at its next start.
 *
 * Reports:
 * - the backfill sweep's query plan and time;
 * - CPU and memory over the run;
 * - for a sample of the pages it refreshed, whether their stored rows equal
 *   a fresh extraction of the stored revision;
 * - whether the delta log matches the rows (logged adds exist, logged
 *   removals are gone) and the in-RAM index finds each new span by its
 *   own vector;
 * - query embedding time with the current EMBED_THREADS.
 *
 * Usage: MINUTES=20 node tools/wiki-index/scripts/refresh-trial.js
 * Needs DATABASE_URL and WIKIMEDIA_USER_AGENT.
 */
const { loadEnv } = await import('../../../lib/load-env.js');
loadEnv();
const log = (text) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${text}`);
const minutes = Number(process.env.MINUTES) || 20;
const sample = Number(process.env.SAMPLE) || 25;

const { getPool } = await import('../../../server/db/pool.js');
const { startLoadingSpanIndex, searchIndex, getSpanIndex } = await import('../../../pipeline/stages/wiki_searcher/spanIndex.js');
const { embedQueries } = await import('../../../pipeline/stages/wiki_searcher/arcticEmbeddings.js');
const { extractSpans } = await import('../spanExtractor.js');
const { SPAN_OPTIONS } = await import('../embeddingIndex.js');
const { canonical } = await import('../../../server/wiki-refresh/pageSpans.js');
const { createWikimediaClient } = await import('../../../server/wiki-refresh/wikimedia.js');
const { startWikiRefresh, stopWikiRefresh } = await import('../../../server/wiki-refresh/refresher.js');
const pool = getPool();

// The sweep reads indexed pages 50 at a time in page_id order: it must use the page_id index, not scan.
const plan = await pool.query(
  `EXPLAIN (ANALYZE, BUFFERS) SELECT page_id, max(version_identifier) AS revision FROM wiki_citation_spans
   WHERE page_id > 1000000 GROUP BY page_id ORDER BY page_id LIMIT 50`
);
log(`sweep query plan:\n${plan.rows.map((row) => `  ${row['QUERY PLAN']}`).join('\n')}`);
const { rows: [nulls] } = await pool.query('SELECT count(*)::bigint AS n FROM wiki_citation_spans WHERE page_id IS NULL');
log(`rows without a page_id (the refresher can't reach them): ${nulls.n}`);

// Query embedding speed, before the run loads anything else.
const terms = ['moon landing hoax', 'Apollo 11 footage', 'Stanley Kubrick', 'NASA budget 1969', 'Van Allen radiation belts', 'flag waving on the moon',
  'lunar retroreflector', 'Soviet space program', 'Neil Armstrong interview', 'Hasselblad camera', 'shadows in moon photos', 'Saturn V rocket'];
await embedQueries(terms.slice(0, 1)); // load the model
const embedTimes = [];
for (let i = 0; i < 3; i++) {
  const start = performance.now();
  await embedQueries(terms);
  embedTimes.push(performance.now() - start);
}
log(`embedding ${terms.length} queries (EMBED_THREADS=${process.env.EMBED_THREADS || 'default'}): ${embedTimes.map((ms) => `${Math.round(ms)} ms`).join(', ')}`);

const index = await startLoadingSpanIndex({ log });
const startCounts = { added: index.delta.added, removed: index.delta.removedCount };
const { rows: [{ table: deltaTable }] } = await pool.query("SELECT to_regclass('wiki_span_index_delta')::text AS table");
const seqBefore = deltaTable ? Number((await pool.query('SELECT COALESCE(max(seq), 0) AS seq FROM wiki_span_index_delta')).rows[0].seq) : 0;
const { rows: [{ now: trialStart }] } = await pool.query('SELECT now()');

// The run.
const cpuStart = process.cpuUsage();
const wallStart = Date.now();
let peakRss = 0;
const memoryTimer = setInterval(() => {
  peakRss = Math.max(peakRss, process.memoryUsage().rss);
}, 5000);
startWikiRefresh({ log: (text) => log(`[wiki-refresh] ${text}`), statsMs: 5 * 60_000 });
await new Promise((resolve) => setTimeout(resolve, minutes * 60_000));
log('stopping the refresher...');
await stopWikiRefresh({ timeoutMs: 120_000 });
clearInterval(memoryTimer);
const cpu = process.cpuUsage(cpuStart);
const cpuSeconds = (cpu.user + cpu.system) / 1e6;
const wallSeconds = (Date.now() - wallStart) / 1000;
log(`run: ${(wallSeconds / 60).toFixed(1)} min, ${cpuSeconds.toFixed(0)} CPU-s (${(cpuSeconds / wallSeconds).toFixed(2)} cores on average, ` +
  `$${((cpuSeconds / wallSeconds) * 20).toFixed(2)}/month at that rate), peak RSS ${(peakRss / 2 ** 30).toFixed(2)} GB`);

// What it did.
const { rows: [done] } = await pool.query('SELECT count(*)::int AS pages FROM wiki_refresh_pages WHERE refreshed_at >= $1', [trialStart]);
const { rows: [queue] } = await pool.query("SELECT count(*)::int AS total, count(*) FILTER (WHERE first_seen < now() - interval '1 hour')::int AS due FROM wiki_refresh_queue");
const { rows: state } = await pool.query('SELECT name, value FROM wiki_refresh_state');
log(`pages refreshed: ${done.pages}; queue ${queue.total} (${queue.due} due); state ${JSON.stringify(Object.fromEntries(state.map((row) => [row.name, row.value])))}`);

// 1. A sample of refreshed pages: stored rows == a fresh extraction of the stored revision.
const wiki = createWikimediaClient({ userAgent: process.env.WIKIMEDIA_USER_AGENT, perMinute: 120, log });
const { rows: pages } = await pool.query(
  `SELECT p.page_id, p.revision, (SELECT title FROM wiki_citation_spans s WHERE s.page_id = p.page_id LIMIT 1) AS title
   FROM wiki_refresh_pages p WHERE refreshed_at >= $1 ORDER BY random() LIMIT ${sample}`,
  [trialStart]
);
const placeKey = (values) => canonical(values);
let matching = 0;
for (const page of pages) {
  let title = page.title;
  if (!title) {
    const info = await wiki.api({ action: 'query', prop: 'info', pageids: String(page.page_id) });
    title = info.query.pages[0]?.title;
  }
  const html = await wiki.html(page.revision);
  if (html === null || !title) {
    log(`  page ${page.page_id}: revision ${page.revision} not readable; skipped`);
    continue;
  }
  const { spans, unembedded } = extractSpans({ name: title, article_body: { html } }, SPAN_OPTIONS);
  const { rows: stored } = await pool.query('SELECT title, section, kind, unit_index, span_index, span_text, citations FROM wiki_citation_spans WHERE page_id = $1', [page.page_id]);
  const { rows: storedUnembedded } = await pool.query('SELECT section, kind, unit_index, span_index, span_text, citations, reason FROM wiki_citation_spans_unembedded WHERE page_id = $1', [page.page_id]);
  const want = spans.map((s) => placeKey([title, s.section, s.kind, s.unitIndex, s.spanIndex, s.text, s.citations])).sort();
  const have = stored.map((r) => placeKey([r.title, r.section, r.kind, r.unit_index, r.span_index, r.span_text, r.citations])).sort();
  const wantU = unembedded.map((s) => placeKey([s.section, s.kind, s.unitIndex, s.spanIndex, s.text, s.citations, s.reason])).sort();
  const haveU = storedUnembedded.map((r) => placeKey([r.section, r.kind, r.unit_index, r.span_index, r.span_text, r.citations, r.reason])).sort();
  const same = want.join('\n') === have.join('\n') && wantU.join('\n') === haveU.join('\n');
  if (same) matching++;
  else {
    const missing = want.filter((key) => !have.includes(key)).length;
    const extra = have.filter((key) => !want.includes(key)).length;
    log(`  page ${page.page_id} (${title}) rev ${page.revision}: MISMATCH — ${missing} span(s) missing, ${extra} extra; unembedded ${wantU.length} vs ${haveU.length} stored`);
  }
}
log(`rows match a fresh extraction for ${matching} of ${pages.length} sampled pages`);

// 2. The delta log against the rows and the in-RAM index.
const { rows: deltaRows } = await pool.query('SELECT span_id, list_id FROM wiki_span_index_delta WHERE seq > $1', [seqBefore]);
const adds = deltaRows.filter((row) => row.list_id !== null).map((row) => row.span_id);
const removes = deltaRows.filter((row) => row.list_id === null).map((row) => row.span_id);
const { rows: [{ present }] } = await pool.query('SELECT count(*)::int AS present FROM wiki_citation_spans WHERE id = ANY($1::bigint[])', [adds]);
const { rows: [{ lingering }] } = await pool.query('SELECT count(*)::int AS lingering FROM wiki_citation_spans WHERE id = ANY($1::bigint[])', [removes]);
const live = getSpanIndex();
log(`delta log this run: ${adds.length} adds (${present} in the table), ${removes.length} removals (${lingering} still in the table; should be 0); ` +
  `in-RAM index: +${live.delta.added - startCounts.added} −${live.delta.removedCount - startCounts.removed}`);
const probeIds = adds.slice().sort(() => Math.random() - 0.5).slice(0, 50);
let found = 0;
if (probeIds.length > 0) {
  const { rows } = await pool.query('SELECT id, embedding::text AS embedding FROM wiki_citation_spans WHERE id = ANY($1::bigint[])', [probeIds]);
  for (const row of rows) {
    const hits = searchIndex(live, Float32Array.from(JSON.parse(row.embedding)), { probes: 64, candidates: 200 });
    if (hits.some((hit) => hit.id === Number(row.id))) found++;
  }
  log(`new spans found by searching for their own vector (64 probes, 200 candidates): ${found} of ${rows.length}`);
}
await pool.end();
process.exit(0);
