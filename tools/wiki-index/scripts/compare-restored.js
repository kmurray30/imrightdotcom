#!/usr/bin/env node
/**
 * Does the span index find the same in two databases (a restored copy and the original)? Searches past
 * claims in both, without the live site's time limit on the exact scores: with it, a slow disk
 * leaves some scores rough, and two runs on the same database differ.
 *
 * Only reads. Loads one index at a time (~5 GB of RAM). DATABASE_URL (also gives the claims),
 * OTHER_DATABASE_URL, CLAIM_IDS (article ids with commas; default: all), EMBED_MODEL_CACHE_DIR.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

if (!process.env.SIDE) {
  const self = fileURLToPath(import.meta.url);
  const run = (SIDE, url) => {
    const { status } = spawnSync(process.execPath, [self], { stdio: 'inherit', env: { ...process.env, SIDE, DATABASE_URL: url } });
    if (status !== 0) throw new Error(`the search in database ${SIDE} failed`);
    return JSON.parse(fs.readFileSync(`side-${SIDE}.json`, 'utf8'));
  };
  const a = run('1', process.env.DATABASE_URL);
  const b = run('2', process.env.OTHER_DATABASE_URL);
  const terms = Object.keys(a);
  const different = terms.filter((term) => !isDeepStrictEqual(a[term], b[term]));
  const spans = Object.values(a).flat();
  console.log(`${terms.length} terms, ${spans.length} results, ${spans.filter((s) => !s.exact).length} rough scores: ${different.length} terms differ${terms.length === Object.keys(b).length ? '' : ' (and the terms do)'}`);
  process.exit(different.length || terms.length !== Object.keys(b).length ? 1 : 0);
}

process.env.PGOPTIONS = '-c default_transaction_read_only=on';
process.env.DB_STATEMENT_TIMEOUT_MS = '600000';
const { getPool } = await import('../../../server/db/pool.js');
const { startLoadingSpanIndex } = await import('../../../pipeline/stages/wiki_searcher/spanIndex.js');
const { searchSpans } = await import('../../../pipeline/stages/wiki_searcher/spanSearch.js');
const { termsFor } = await import('../../../pipeline/stages/wiki_searcher/providers/spans.js');

let terms;
if (process.env.SIDE === '1') {
  const wanted = process.env.CLAIM_IDS?.split(',');
  const { rows } = await getPool().query(`
    SELECT article_id::text AS id, debug_data->'conspiracy' AS conspiracy FROM pipeline_debug
    WHERE jsonb_typeof(debug_data->'conspiracy'->'angles') = 'array'`);
  terms = [...new Set(rows.filter(({ id }) => !wanted || wanted.includes(id)).flatMap(({ conspiracy }) => {
    try { return termsFor(conspiracy).terms; } catch { return []; }
  }))];
  fs.writeFileSync('terms.json', JSON.stringify(terms));
} else terms = JSON.parse(fs.readFileSync('terms.json', 'utf8'));

await startLoadingSpanIndex({ log: console.log });
const results = {};
for (let i = 0; i < terms.length; i += 10) {
  const batch = terms.slice(i, i + 10);
  (await searchSpans(batch, { limit: 30, budgetMs: 600_000 })).forEach((spans, j) => { results[batch[j]] = spans; });
  if (i % 100 === 0) console.log(`database ${process.env.SIDE}: ${i}/${terms.length} terms`);
}
fs.writeFileSync(`side-${process.env.SIDE}.json`, JSON.stringify(results));
process.exit(0);
