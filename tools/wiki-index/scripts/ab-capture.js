#!/usr/bin/env node
/**
 * Records what the span index and the hybrid search return for the site's own past claims, with the
 * search queries those runs really used, so the two can be compared after the index is gone.
 *
 * - ours.ndjson.gz: every claim, the span index's results per term.
 * - citations.ndjson.gz: as many claims as MAX_WIKIVECTORS_SEARCHES (default 0) allows, spread evenly:
 *   the hybrid's results per term, the time each side took, and the citations each hands the writer,
 *   with and without the dead-link check.
 *
 * Only reads the database.
 *
 * Run by tools/db-archive/railway-job.js (needs ~5 GB of RAM and the database nearby); writes to the
 * current folder. DATABASE_URL, EMBED_MODEL_CACHE_DIR, WIKIVECTORS_API_KEY, LINK_STORE_*;
 * COMPARED_ONLY=1 skips ours.ndjson.gz.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import zlib from 'node:zlib';

process.env.PGOPTIONS = '-c default_transaction_read_only=on';
const { getPool } = await import('../../../server/db/pool.js');
const { startLoadingSpanIndex } = await import('../../../pipeline/stages/wiki_searcher/spanIndex.js');
const { fetchWiki } = await import('../../../pipeline/stages/wiki_searcher/index.js');
const { fetchWiki: fetchHybrid } = await import('../../../pipeline/stages/wiki_searcher/providers/hybrid.js');
const { termsFor } = await import('../../../pipeline/stages/wiki_searcher/providers/spans.js');
const { filterWiki } = await import('../../../pipeline/stages/wiki_filterer/index.js');
const { extract } = await import('../../../pipeline/stages/ref_extractor/index.js');

let searchesLeft = Number(process.env.MAX_WIKIVECTORS_SEARCHES) || 0;
const realFetch = globalThis.fetch;
let quota = null;
globalThis.fetch = async (input, init) => {
  const response = await realFetch(input, init);
  if (String(input?.url ?? input).startsWith('https://wikivectors.com/')) {
    searchesLeft -= 1;
    quota = Object.fromEntries([...response.headers].filter(([name]) => /ratelimit|credits/i.test(name)));
  }
  return response;
};

const KEEP_FREE = 60;
const save = (name, rows) => fs.writeFileSync(name, zlib.gzipSync(rows.map((row) => JSON.stringify(row)).join('\n')));
async function timed(fn) {
  const start = performance.now();
  try {
    return { value: await fn(), ms: Math.round(performance.now() - start) };
  } catch (error) {
    return { error: String(error?.message ?? error), ms: Math.round(performance.now() - start) };
  }
}

const { rows } = await getPool().query(`
  SELECT d.article_id::text AS id, d.debug_data->'conspiracy' AS conspiracy FROM pipeline_debug d
  WHERE jsonb_typeof(d.debug_data->'conspiracy'->'angles') = 'array' ORDER BY d.created_at DESC`);
const seen = new Set();
const claims = rows.filter(({ conspiracy }) => {
  const key = String(conspiracy.topic ?? '').toLowerCase().trim();
  try { termsFor(conspiracy); } catch { return false; }
  return key && !seen.has(key) && seen.add(key);
});
console.log(`${rows.length} runs, ${claims.length} different claims`);
// Spread evenly and the same every time, whatever the claims are.
const order = [...claims].sort((a, b) => (crypto.createHash('md5').update(a.id).digest('hex') < crypto.createHash('md5').update(b.id).digest('hex') ? -1 : 1));

await startLoadingSpanIndex({ log: console.log });
await fetchWiki(claims[0].conspiracy, { provider: 'spans' }); // loads the query model

const ours = new Map();
const compared = [];
for (const { id, conspiracy } of order) {
  const need = termsFor(conspiracy).terms.length;
  if (searchesLeft < need) break;
  // Only the month's free searches (paid credits are used after them), less a few for the live site.
  if (quota && !(Number(quota['x-ratelimit-remaining']) >= need + KEEP_FREE)) {
    console.log(`stopping: ${JSON.stringify(quota)}`);
    break;
  }
  const [own, hybrid] = [await timed(() => fetchWiki(conspiracy, { provider: 'spans' })), {}];
  const stats = {};
  Object.assign(hybrid, await timed(() => fetchHybrid(conspiracy, { stats })), { stats });
  ours.set(id, own);
  const sides = {};
  for (const [side, result] of [['ours', own], ['hybrid', hybrid]]) {
    if (result.error) { sides[side] = { error: result.error, ms: result.ms }; continue; }
    const checked = await timed(async () => extract(conspiracy, await filterWiki(conspiracy, result.value), {}));
    const unchecked = await timed(async () => extract(conspiracy, await filterWiki(conspiracy, result.value), { check_links: false }));
    sides[side] = { searchMs: result.ms, citeMs: checked.ms, error: checked.error, extracted: checked.value?.extracted, linkStats: checked.value?.stats?.linkStats, unchecked: unchecked.value?.extracted, stats: side === 'hybrid' ? stats : undefined };
  }
  compared.push({ id, conspiracy, spanMatches: hybrid.value?.span_matches, ...sides });
  const count = (s) => (sides[s].extracted ? Object.values(sides[s].extracted).flat().length : sides[s].error);
  console.log(`${compared.length}. ours ${count('ours')} citations in ${own.ms} ms, hybrid ${count('hybrid')} in ${hybrid.ms} ms; ${searchesLeft} searches left; ${JSON.stringify(quota)}`);
  if (compared.length % 5 === 0) save('citations.ndjson.gz', compared);
}
save('citations.ndjson.gz', compared);

if (process.env.COMPARED_ONLY) process.exit(0);

let next = 0;
await Promise.all(Array.from({ length: 4 }, async () => {
  while (next < claims.length) {
    const { id, conspiracy } = claims[next++];
    if (!ours.has(id)) ours.set(id, await timed(() => fetchWiki(conspiracy, { provider: 'spans' })));
    if (ours.size % 50 === 0) console.log(`span index: ${ours.size}/${claims.length} claims`);
  }
}));
save('ours.ndjson.gz', claims.map(({ id, conspiracy }) => ({ id, conspiracy, ms: ours.get(id).ms, error: ours.get(id).error, spanMatches: ours.get(id).value?.span_matches })));
console.log(`saved: ${claims.length} claims from the span index (${[...ours.values()].filter((r) => r.error).length} failed), ${compared.length} from both`);
process.exit(0);
