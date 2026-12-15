#!/usr/bin/env node
/**
 * How current the span index is: the stored revision ids at a few
 * percentiles (from a 0.1% sample of wiki_citation_spans), each with its
 * date from Wikipedia, plus the newest complete index build. Read-only.
 *
 *   WIKIMEDIA_USER_AGENT="name/1.0 (https://example.org/)" node tools/wiki-index/scripts/index-freshness.js
 */
import { getPool } from '../../../server/db/pool.js';

const pool = getPool();
if (!pool) throw new Error('DATABASE_URL is not set.');
const userAgent = process.env.WIKIMEDIA_USER_AGENT || 'span-index-freshness/1.0';

const { rows: [{ revisions }] } = await pool.query(
  `SELECT percentile_disc(ARRAY[0.01, 0.1, 0.5, 0.9, 0.99, 1]) WITHIN GROUP (ORDER BY version_identifier) AS revisions
   FROM wiki_citation_spans TABLESAMPLE SYSTEM (0.1)`
);
const { rows: [build] } = await pool.query(
  `SELECT version, built_at, spans FROM wiki_span_index_meta WHERE status = 'complete' ORDER BY version DESC LIMIT 1`
);
const params = new URLSearchParams({ action: 'query', prop: 'revisions', revids: revisions.join('|'), rvprop: 'ids|timestamp', format: 'json', formatversion: '2' });
const response = await fetch(`https://en.wikipedia.org/w/api.php?${params}`, { headers: { 'User-Agent': userAgent } });
const body = await response.json();
const dates = new Map((body.query?.pages ?? []).flatMap((page) => (page.revisions ?? []).map((r) => [String(r.revid), r.timestamp])));
console.log('[freshness] newest complete index build:', JSON.stringify(build));
['1%', '10%', '50%', '90%', '99%', 'max'].forEach((label, i) => {
  console.log(`[freshness] stored revision at ${label}: ${revisions[i]} (${dates.get(String(revisions[i])) ?? 'date unknown'})`);
});
await pool.end();
