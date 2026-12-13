/**
 * Semantic search over the cited spans (wiki_citation_spans): each search
 * term is embedded with arctic (arcticEmbeddings.js, the model that embedded
 * the spans) and searched in three steps:
 *
 * 1. Candidates from the in-RAM IVF-PQ index (spanIndex.js): the RERANK best
 *    by approximate score.
 * 2. Re-rank: the exact stored vectors of every term's candidates, fetched
 *    from Postgres once per call (terms share candidates) under a time
 *    budget. A candidate not fetched in time keeps its approximate score, so
 *    a slow disk makes results slightly less exact, never late.
 * 3. Text and citations of each term's best `limit` spans.
 *
 * Measured on all 59M spans against exact search (compare-quantization.js):
 * 256-dim PQ with 32 bytes, re-ranking 200, finds 0.92 of the exact top 10
 * and loses 0.001 similarity (of 0.592); the fetch takes ~2 s for 16 terms.
 */
import { getPool } from '../imright/scripts/db.js';
import { embedQueries } from './arcticEmbeddings.js';
import { SPANS_TABLE } from './embeddingIndex.js';
import { getSpanIndex, searchIndex } from './spanIndex.js';

// Lists scanned per term (SPAN_SEARCH_PROBES overrides); set from build-span-index.js's measurements.
const DEFAULT_PROBES = 32;
const RERANK = 200; // candidates per term re-ranked by their exact vectors
const RERANK_BUDGET_MS = 4000;
const FETCH_CHUNK = 400; // ids per fetch query
const FETCH_CONCURRENCY = 8;

const yieldToEventLoop = () => new Promise((resolve) => setImmediate(resolve));

/** halfvec text output ("[0.1,-0.2,...]") as floats. */
function parseVector(text) {
  return Float32Array.from(text.slice(1, -1).split(','), Number);
}

/**
 * Exact stored vectors of `ids`, fetched in chunks, FETCH_CONCURRENCY at a
 * time, until `deadline`: each chunk's statement times out at the deadline,
 * and chunks not started by then are skipped. Returns id → vector for what
 * arrived.
 */
async function fetchVectors(pool, ids, deadline) {
  const vectors = new Map();
  const chunks = [];
  for (let i = 0; i < ids.length; i += FETCH_CHUNK) chunks.push(ids.slice(i, i + FETCH_CHUNK));
  let next = 0;
  async function worker() {
    while (next < chunks.length) {
      const chunk = chunks[next++];
      const remaining = deadline - Date.now();
      if (remaining < 100) return;
      const client = await pool.connect();
      const onClientError = () => {}; // a dropped connection rejects the query instead of crashing the process
      client.on('error', onClientError);
      try {
        await client.query('BEGIN');
        await client.query(`SET LOCAL statement_timeout = ${Math.max(100, Math.round(remaining))}`);
        const { rows } = await client.query(`SELECT id, embedding::text AS embedding FROM ${SPANS_TABLE} WHERE id = ANY($1::bigint[])`, [chunk]);
        await client.query('COMMIT');
        for (const row of rows) vectors.set(Number(row.id), parseVector(row.embedding));
      } catch {
        await client.query('ROLLBACK').catch(() => {}); // timed out or failed: these candidates keep their approximate scores
      } finally {
        client.removeListener('error', onClientError);
        client.release();
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(FETCH_CONCURRENCY, chunks.length) }, worker));
  return vectors;
}

/**
 * @param {string[]} terms
 * @param {object} [options]
 * @param {number} [options.limit] - Spans returned per term.
 * @param {number} [options.probes] - Lists scanned per term.
 * @param {number} [options.rerank] - Candidates per term re-ranked exactly (0: approximate order only).
 * @param {number} [options.budgetMs] - Time allowed for the re-rank fetch.
 * @param {object} [options.timings] - Filled with embedMs, indexMs, rerankMs, fetchMs and how many candidates were re-ranked.
 * @returns {Promise<Array<Array<{ id: number, title: string, section: string, kind: string, text: string, citations: object[], score: number, exact: boolean }>>>}
 *   Per term (in input order), its best spans first; score is cosine similarity (exact when `exact`, else the index's estimate).
 */
export async function searchSpans(terms, options = {}) {
  const index = getSpanIndex();
  if (!index) throw new Error('the span index is not loaded yet');
  const pool = getPool();
  if (!pool) throw new Error('DATABASE_URL is not set; cannot search the wiki citation spans.');
  const limit = options.limit ?? 20;
  const probes = options.probes ?? Math.max(1, Math.floor(Number(process.env.SPAN_SEARCH_PROBES) || DEFAULT_PROBES));
  const rerank = options.rerank ?? RERANK;
  const timings = options.timings ?? {};

  let start = performance.now();
  const vectors = await embedQueries(terms);
  timings.embedMs = performance.now() - start;

  start = performance.now();
  const candidates = [];
  for (const vector of vectors) {
    candidates.push(searchIndex(index, vector, { probes, candidates: Math.max(limit, rerank) }));
    await yieldToEventLoop(); // each term is tens of milliseconds of CPU: let requests in between
  }
  timings.indexMs = performance.now() - start;

  start = performance.now();
  const toFetch = [...new Set(candidates.flatMap((list) => list.slice(0, rerank).map((c) => c.id)))];
  const exactVectors = rerank > 0 ? await fetchVectors(pool, toFetch, Date.now() + (options.budgetMs ?? RERANK_BUDGET_MS)) : new Map();
  timings.rerankMs = performance.now() - start;
  timings.reranked = exactVectors.size;
  timings.rerankRequested = toFetch.length;

  const best = candidates.map((list, t) => {
    const query = vectors[t];
    return list
      .map((candidate, rank) => {
        const stored = rank < rerank ? exactVectors.get(candidate.id) : undefined;
        if (!stored) return { id: candidate.id, score: candidate.score, exact: false };
        let dot = 0;
        for (let d = 0; d < stored.length; d++) dot += stored[d] * query[d];
        return { id: candidate.id, score: dot, exact: true };
      })
      .sort((a, b) => b.score - a.score)
      .slice(0, limit);
  });

  start = performance.now();
  const ids = [...new Set(best.flat().map((span) => span.id))];
  const { rows } = await pool.query(`SELECT id, title, section, kind, span_text, citations FROM ${SPANS_TABLE} WHERE id = ANY($1::bigint[])`, [ids]);
  timings.fetchMs = performance.now() - start;
  const rowsById = new Map(rows.map((row) => [Number(row.id), row]));
  return best.map((list) =>
    list
      .filter((span) => rowsById.has(span.id)) // gone since the index was built
      .map((span) => {
        const row = rowsById.get(span.id);
        return { id: span.id, title: row.title, section: row.section, kind: row.kind, text: row.span_text, citations: row.citations, score: span.score, exact: span.exact };
      })
  );
}
