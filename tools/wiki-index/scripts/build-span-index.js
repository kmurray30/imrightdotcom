#!/usr/bin/env node
/**
 * Builds the in-RAM span search index (pipeline/stages/wiki_searcher/spanIndex.js) and
 * measures it, without touching the live site.
 *
 * Build:
 * 1. Train LISTS coarse centroids (k-means on a SAMPLE of span vectors, on
 *    worker threads), then 32 PQ codebooks on the sample's residuals.
 * 2. One pass over every span (streamed from Postgres in id ranges; retried
 *    on a dropped connection, no statement timeout): its list and the PQ
 *    code of its residual. The same pass computes the exact top 10 of the
 *    evaluation queries (evalQueries.js), saved with the index.
 * 3. Write it as a new version of wiki_span_index_meta / _lists, mark it
 *    complete, and delete older versions, and the part of the refresher's
 *    delta log (wiki_span_index_delta) the pass already saw. Restart the
 *    app to load it.
 *
 * Measure (also alone, with --measure-only): load the index from Postgres as
 * the site does, then through the site's own searchSpans():
 * - quality at several probe counts: recall of the exact top 10 and the
 *   similarity lost, re-ranking 200;
 * - speed: each real claim's terms in one call (as a pipeline run does),
 *   then two claims at once; with the time each step took.
 *
 * Usage: node tools/wiki-index/scripts/build-span-index.js [--build-only | --measure-only | --measure-first]
 *   --measure-first: measure the current index, then build and measure a new one (each in its own process).
 *   LISTS (default 2048), SAMPLE (default 400000), CHUNK_IDS (default 250000), WORKERS (default cores - 1)
 */
import os from 'os';
import { spawnSync } from 'child_process';
import { fileURLToPath } from 'url';
import { Worker, isMainThread, parentPort, workerData } from 'worker_threads';
import { decodeHalfInto, kmeans, centroidNorms, TopK, rng } from '../../../pipeline/stages/wiki_searcher/pq.js';
import { nearestList, listNorms, encodeResidual, makeIndex } from '../../../pipeline/stages/wiki_searcher/spanIndex.js';

const DIMS = 256;
const M = 32;
const SUB = DIMS / M;
const K = 10;
const BATCH = 8192;
const COARSE_ITERATIONS = 20;
const PQ_ITERATIONS = 15;

/** "min / p10 / median / p90 / p99 / max" of list sizes. */
function sizeSummary(sizes) {
  const sorted = Float64Array.from(sizes).sort();
  const at = (q) => Math.round(sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]).toLocaleString();
  return `min ${at(0)}, p10 ${at(0.1)}, median ${at(0.5)}, p90 ${at(0.9)}, p99 ${at(0.99)}, max ${at(1)}`;
}

// ------------------------------------------------------------------ worker
function workerMain() {
  const { sample, sampleRows, from, to } = workerData;
  let setup = null;

  parentPort.on('message', (message) => {
    if (message.type === 'coarse-step') {
      // Assign this worker's slice of the sample to the nearest centroid; return partial sums.
      const { centroids, norms, lists } = message;
      const sums = new Float64Array(lists * DIMS);
      const counts = new Int32Array(lists);
      const assignment = new Int32Array(to - from);
      for (let i = from; i < to; i++) {
        const list = nearestList(centroids, norms, lists, DIMS, sample, i * DIMS);
        assignment[i - from] = list;
        counts[list]++;
        for (let d = 0; d < DIMS; d++) sums[list * DIMS + d] += sample[i * DIMS + d];
      }
      parentPort.postMessage({ type: 'coarse-step', sums, counts, assignment }, [sums.buffer, counts.buffer, assignment.buffer]);
      return;
    }
    if (message.type === 'train-pq') {
      const centroids = kmeans(message.residuals, sampleRows, DIMS, message.start, SUB, 256, { iterations: PQ_ITERATIONS, seed: 101 + message.start });
      parentPort.postMessage({ type: 'trained', id: message.id, centroids }, [centroids.buffer]);
      return;
    }
    if (message.type === 'setup') {
      const { lists, centroids, codebooks, queries } = message;
      const q = queries.length / DIMS;
      setup = {
        index: makeIndex({ lists, dims: DIMS, m: M, centroids, codebooks, listOffsets: new Uint32Array(lists + 1), ids: new Uint32Array(0), codes: new Uint8Array(0) }),
        norms: listNorms(centroids, lists, DIMS),
        queries,
        q,
        exact: Array.from({ length: q }, () => new TopK(K)),
        vector: new Float32Array(DIMS),
        scratch: new Float32Array(DIMS),
      };
      parentPort.postMessage({ type: 'ready' });
      return;
    }
    if (message.type === 'batch') {
      const { ids, half, count } = message;
      const { index, norms, queries, q, exact, vector, scratch } = setup;
      const lists = new Uint16Array(count);
      const codes = new Uint8Array(count * M);
      const outIds = new Uint32Array(count);
      for (let r = 0; r < count; r++) {
        decodeHalfInto(half, r * 2 * DIMS, DIMS, vector, 0);
        const list = nearestList(index.centroids, norms, index.lists, DIMS, vector, 0);
        lists[r] = list;
        outIds[r] = ids[r];
        encodeResidual(index, vector, 0, list, scratch, codes, r * M);
        for (let i = 0; i < q; i++) {
          let dot = 0;
          for (let d = 0; d < DIMS; d++) dot += vector[d] * queries[i * DIMS + d];
          if (dot > exact[i].floor) exact[i].push(dot, ids[r]);
        }
      }
      parentPort.postMessage({ type: 'encoded', lists, codes, ids: outIds, count }, [lists.buffer, codes.buffer, outIds.buffer]);
      return;
    }
    if (message.type === 'finish') {
      parentPort.postMessage({ type: 'exact', exact: setup.exact.map((top) => top.sorted()) });
    }
  });
}

// ------------------------------------------------------------------ main
async function main() {
  const { loadEnv } = await import('../../../lib/load-env.js');
  loadEnv();
  process.env.DB_STATEMENT_TIMEOUT_MS ??= '0'; // the measurement's own queries may wait on a slow disk
  const log = (text) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${text}`);
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error('DATABASE_URL is not set.');
  if (process.argv.includes('--measure-first')) {
    // Separate processes: measure() keeps the loaded index in memory, and each run's RSS should be its own.
    const script = fileURLToPath(import.meta.url);
    const before = spawnSync(process.execPath, [script, '--measure-only'], { stdio: 'inherit' });
    log(`Measuring the current index ${before.status === 0 ? 'done' : `failed (exit ${before.status})`}; building a new one.`);
    const after = spawnSync(process.execPath, [script], { stdio: 'inherit' });
    process.exit(after.status ?? 1);
  }
  if (!process.argv.includes('--measure-only')) await build({ connectionString, log });
  if (!process.argv.includes('--build-only')) await measure({ log });
  process.exit(0);
}

async function build({ connectionString, log }) {
  const { default: pg } = await import('pg');
  const { default: copyStreams } = await import('pg-copy-streams');
  const { Readable } = await import('stream');
  const { pipeline } = await import('stream/promises');
  const { shouldUseSsl } = await import('../../../server/db/pool.js');
  const { createCopyReader, eachRow } = await import('../../../pipeline/stages/wiki_searcher/spanCopy.js');
  const { embedQueries } = await import('../../../pipeline/stages/wiki_searcher/arcticEmbeddings.js');
  const { INDEX_TABLES_SQL, INDEX_META_TABLE, INDEX_LISTS_TABLE, INDEX_DELTA_TABLE, DELTA_WRITE_LOCK } = await import('../../../pipeline/stages/wiki_searcher/spanIndex.js');
  const { binaryCopyRows, encodeInt4 } = await import('../vectorCopy.js');
  const { EVAL_QUERIES } = await import('./evalQueries.js');

  const lists = Number(process.env.LISTS) || 2048;
  const sampleTarget = Number(process.env.SAMPLE) || 400_000;
  const chunkIds = Number(process.env.CHUNK_IDS) || 250_000;
  const workerCount = Number(process.env.WORKERS) || Math.max(1, os.cpus().length - 1);
  const reader = createCopyReader({ connectionString, log });

  // Evaluation queries, embedded as the site embeds them.
  const queryVectors = await embedQueries(EVAL_QUERIES);
  const queries = new Float32Array(EVAL_QUERIES.length * DIMS);
  queryVectors.forEach((v, i) => queries.set(v, i * DIMS));

  // Sample: pages drawn from the whole table. (No LIMIT: a LIMIT on a block sample keeps only the
  // pages it reaches first, which left part of the table out of training and its spans piled into a few lists.)
  const { rows: [{ estimate: tableRows }] } = await reader.query(`SELECT reltuples::bigint AS estimate FROM pg_class WHERE relname = 'wiki_citation_spans'`);
  const percent = Math.min(100, (sampleTarget / Math.max(1, Number(tableRows))) * 100);
  log(`Fetching a ~${sampleTarget.toLocaleString()}-span training sample (${percent.toFixed(3)}% of pages)...`);
  const sampleBuffer = await reader.copyAll(
    `COPY (SELECT embedding FROM wiki_citation_spans TABLESAMPLE SYSTEM (${percent.toFixed(4)}) REPEATABLE (11)) TO STDOUT (FORMAT binary)`
  );
  const offsets = [];
  eachRow(sampleBuffer, ([[offset]]) => offsets.push(offset + 4));
  const sampleRows = offsets.length;
  const sample = new Float32Array(new SharedArrayBuffer(sampleRows * DIMS * 4));
  offsets.forEach((offset, i) => decodeHalfInto(sampleBuffer, offset, DIMS, sample, i * DIMS));
  log(`Sample: ${sampleRows.toLocaleString()} spans.`);

  // Workers, each owning a slice of the sample for the coarse k-means.
  const per = Math.ceil(sampleRows / workerCount);
  const workers = Array.from({ length: workerCount }, (_, w) =>
    new Worker(new URL(import.meta.url), { workerData: { sample, sampleRows, from: Math.min(sampleRows, w * per), to: Math.min(sampleRows, (w + 1) * per) } })
  );
  const pending = workers.map(() => 0);
  const waiters = [];
  const replies = workers.map(() => []);
  const handlers = new Map();
  let onEncoded = null;
  workers.forEach((worker, w) => {
    worker.on('error', (error) => {
      console.error(`worker ${w} failed: ${error.stack || error}`);
      process.exit(1);
    });
    worker.on('message', (message) => {
      if (message.type === 'encoded') {
        onEncoded(message);
        pending[w]--;
        waiters.splice(0).forEach((resolve) => resolve());
      } else if (message.type === 'trained') handlers.get(message.id)(message.centroids);
      else replies[w].shift()?.(message);
    });
  });
  const ask = (w, message, transfer = []) => new Promise((resolve) => {
    replies[w].push(resolve);
    workers[w].postMessage(message, transfer);
  });

  // Coarse centroids: Lloyd's k-means, each step's assignment spread over the workers.
  log(`Training ${lists} coarse centroids (${COARSE_ITERATIONS} iterations, ${workerCount} threads)...`);
  let start = Date.now();
  const random = rng(5);
  const centroids = new Float32Array(lists * DIMS);
  const picked = new Set();
  for (let l = 0; l < lists; l++) {
    let row;
    do row = Math.floor(random() * sampleRows);
    while (picked.has(row));
    picked.add(row);
    centroids.set(sample.subarray(row * DIMS, (row + 1) * DIMS), l * DIMS);
  }
  const assignment = new Int32Array(sampleRows);
  for (let iteration = 0; iteration < COARSE_ITERATIONS; iteration++) {
    const norms = listNorms(centroids, lists, DIMS);
    const parts = await Promise.all(workers.map((_, w) => ask(w, { type: 'coarse-step', centroids, norms, lists })));
    const sums = new Float64Array(lists * DIMS);
    const counts = new Int32Array(lists);
    parts.forEach((part, w) => {
      for (let i = 0; i < sums.length; i++) sums[i] += part.sums[i];
      for (let l = 0; l < lists; l++) counts[l] += part.counts[l];
      assignment.set(part.assignment, Math.min(sampleRows, w * per));
    });
    let empty = 0;
    for (let l = 0; l < lists; l++) {
      if (counts[l] > 0) for (let d = 0; d < DIMS; d++) centroids[l * DIMS + d] = sums[l * DIMS + d] / counts[l];
    }
    // An empty list takes half of the largest one: both centroids nudged apart from its mean.
    for (let l = 0; l < lists; l++) {
      if (counts[l] > 0) continue;
      empty++;
      let largest = 0;
      for (let j = 1; j < lists; j++) if (counts[j] > counts[largest]) largest = j;
      for (let d = 0; d < DIMS; d++) {
        const nudge = (random() < 0.5 ? -1 : 1) * 1e-3;
        const value = centroids[largest * DIMS + d];
        centroids[l * DIMS + d] = value * (1 + nudge);
        centroids[largest * DIMS + d] = value * (1 - nudge);
      }
      counts[l] = counts[largest] >> 1;
      counts[largest] -= counts[l];
    }
    log(`  iteration ${iteration + 1}/${COARSE_ITERATIONS}: sample lists ${sizeSummary(counts)}${empty ? ` (${empty} empty lists split from the largest)` : ''}`);
  }
  // The assignment is from before the last update; recompute it for the residuals the codebooks train on.
  {
    const norms = listNorms(centroids, lists, DIMS);
    const parts = await Promise.all(workers.map((_, w) => ask(w, { type: 'coarse-step', centroids, norms, lists })));
    parts.forEach((part, w) => assignment.set(part.assignment, Math.min(sampleRows, w * per)));
  }
  log(`Coarse centroids trained in ${((Date.now() - start) / 1000).toFixed(0)} s.`);

  // PQ codebooks on the sample's residuals, one k-means per subspace.
  start = Date.now();
  const residuals = new Float32Array(new SharedArrayBuffer(sampleRows * DIMS * 4));
  for (let i = 0; i < sampleRows; i++) {
    const l = assignment[i];
    for (let d = 0; d < DIMS; d++) residuals[i * DIMS + d] = sample[i * DIMS + d] - centroids[l * DIMS + d];
  }
  const codebooks = new Float32Array(M * 256 * SUB);
  let nextTask = 0;
  let nextId = 0;
  await Promise.all(workers.map(async (worker) => {
    while (nextTask < M) {
      const s = nextTask++;
      const id = nextId++;
      const trained = await new Promise((resolve) => {
        handlers.set(id, resolve);
        worker.postMessage({ type: 'train-pq', id, residuals, start: s * SUB });
      });
      codebooks.set(trained, s * 256 * SUB);
    }
  }));
  log(`PQ codebooks trained in ${((Date.now() - start) / 1000).toFixed(0)} s.`);
  await Promise.all(workers.map((_, w) => ask(w, { type: 'setup', lists, centroids, codebooks, queries })));

  // One pass over every span: list + code, collected per list.
  const capacity = new Uint32Array(lists).fill(16_384);
  const sizes = new Uint32Array(lists);
  const listIds = Array.from({ length: lists }, () => new Uint32Array(16_384));
  const listCodes = Array.from({ length: lists }, () => new Uint8Array(16_384 * M));
  onEncoded = ({ lists: assigned, codes, ids, count }) => {
    for (let r = 0; r < count; r++) {
      const l = assigned[r];
      if (sizes[l] === capacity[l]) {
        capacity[l] *= 2;
        const grownIds = new Uint32Array(capacity[l]);
        grownIds.set(listIds[l]);
        listIds[l] = grownIds;
        const grownCodes = new Uint8Array(capacity[l] * M);
        grownCodes.set(listCodes[l]);
        listCodes[l] = grownCodes;
      }
      listIds[l][sizes[l]] = ids[r];
      listCodes[l].set(codes.subarray(r * M, (r + 1) * M), sizes[l] * M);
      sizes[l]++;
    }
  };
  // The delta log up to here is in the table the pass reads: every change logged at or below this
  // seq has committed (each write holds DELTA_WRITE_LOCK until it does), so the pass sees it.
  const deltaCut = await reader.withRetry('delta cut', async (client) => {
    const { rows: [{ table }] } = await client.query('SELECT to_regclass($1)::text AS table', [INDEX_DELTA_TABLE]);
    if (!table) return 0;
    await client.query('BEGIN');
    try {
      await client.query('SELECT pg_advisory_xact_lock($1)', [DELTA_WRITE_LOCK]);
      const { rows: [{ seq }] } = await client.query(`SELECT COALESCE(max(seq), 0) AS seq FROM ${INDEX_DELTA_TABLE}`);
      return Number(seq);
    } finally {
      await client.query('COMMIT');
    }
  });
  const { rows: [range] } = await reader.query(
    `SELECT min(id)::bigint AS lo, max(id)::bigint AS hi, (SELECT reltuples::bigint FROM pg_class WHERE relname = 'wiki_citation_spans') AS estimate FROM wiki_citation_spans`
  );
  const lo = Number(range.lo);
  const hi = Number(range.hi);
  const estimate = Number(range.estimate);
  if (hi >= 2 ** 32) throw new Error(`span ids go up to ${hi}, past the index's 32-bit ids`);
  log(`Encoding ids ${lo.toLocaleString()}–${hi.toLocaleString()} (~${estimate.toLocaleString()} spans) in ranges of ${chunkIds.toLocaleString()}...`);
  const fetchRange = (from) =>
    reader.copyAll(`COPY (SELECT id, embedding FROM wiki_citation_spans WHERE id >= ${from} AND id < ${from + chunkIds}) TO STDOUT (FORMAT binary)`);
  start = Date.now();
  let scanned = 0;
  let lastLog = 0;
  let round = 0;
  let next = fetchRange(lo);
  for (let from = lo; from <= hi; from += chunkIds) {
    const buffer = await next;
    if (from + chunkIds <= hi) next = fetchRange(from + chunkIds); // fetch the next range while this one is encoded
    const rows = [];
    eachRow(buffer, (fields) => rows.push(fields));
    for (let b = 0; b < rows.length; b += BATCH) {
      const batch = rows.slice(b, b + BATCH);
      const ids = new Float64Array(batch.length);
      const half = new Uint8Array(batch.length * 2 * DIMS);
      batch.forEach(([[idOffset], [embeddingOffset]], r) => {
        ids[r] = Number(buffer.readBigInt64BE(idOffset));
        half.set(buffer.subarray(embeddingOffset + 4, embeddingOffset + 4 + 2 * DIMS), r * 2 * DIMS);
      });
      for (;;) {
        const w = round++ % workers.length;
        if (pending[w] < 2) {
          pending[w]++;
          workers[w].postMessage({ type: 'batch', ids, half, count: batch.length }, [ids.buffer, half.buffer]);
          break;
        }
        if (pending.every((n) => n >= 2)) await new Promise((resolve) => waiters.push(resolve));
      }
    }
    scanned += rows.length;
    if (Date.now() - lastLog > 30_000) {
      lastLog = Date.now();
      const rate = scanned / ((Date.now() - start) / 1000);
      log(`${scanned.toLocaleString()} spans read (${((scanned / estimate) * 100).toFixed(1)}%), ${Math.round(rate).toLocaleString()}/s, ~${Math.round((estimate - scanned) / rate / 60)} min left`);
    }
  }
  while (pending.some((n) => n > 0)) await new Promise((resolve) => waiters.push(resolve));
  await reader.end();
  const total = sizes.reduce((sum, n) => sum + n, 0);
  log(`Encoded ${total.toLocaleString()} spans in ${((Date.now() - start) / 60000).toFixed(1)} min. List sizes: ${sizeSummary(sizes)}.`);

  // Exact top 10 of the evaluation queries, merged across workers.
  const exactParts = await Promise.all(workers.map((_, w) => ask(w, { type: 'finish' })));
  await Promise.all(workers.map((worker) => worker.terminate()));
  const exact = EVAL_QUERIES.map((_, i) => {
    const top = new TopK(K);
    for (const part of exactParts) for (const item of part.exact[i]) top.push(item.score, item.id);
    return top.sorted().map(({ id, score }) => ({ id, score }));
  });

  // Write the new version, then retire the old ones.
  const writer = new pg.Client({ connectionString, ssl: shouldUseSsl(connectionString) ? { rejectUnauthorized: false } : false, keepAlive: true });
  writer.on('error', () => {});
  await writer.connect();
  await writer.query('SET statement_timeout = 0');
  for (const sql of INDEX_TABLES_SQL) await writer.query(sql);
  const { rows: [{ version }] } = await writer.query(`SELECT COALESCE(max(version), 0) + 1 AS version FROM ${INDEX_META_TABLE}`);
  const bytes = (typedArray) => Buffer.from(typedArray.buffer, typedArray.byteOffset, typedArray.byteLength);
  await writer.query(
    `INSERT INTO ${INDEX_META_TABLE} (version, status, spans, lists, dims, m, centroids, codebooks, list_sizes, evaluation)
     VALUES ($1, 'building', $2, $3, $4, $5, $6, $7, $8, $9)`,
    [version, total, lists, DIMS, M, bytes(centroids), bytes(codebooks), bytes(sizes), JSON.stringify({ queries: EVAL_QUERIES, exact })]
  );
  log(`Writing version ${version}...`);
  for (let from = 0; from < lists; from += 64) {
    const rows = [];
    for (let l = from; l < Math.min(lists, from + 64); l++) {
      rows.push([encodeInt4(version), encodeInt4(l), bytes(listIds[l].subarray(0, sizes[l])), bytes(listCodes[l].subarray(0, sizes[l] * M))]);
    }
    await pipeline(Readable.from([binaryCopyRows(rows)]), writer.query(copyStreams.from(`COPY ${INDEX_LISTS_TABLE} (version, list_id, ids, codes) FROM STDIN (FORMAT binary)`)));
  }
  await writer.query(`UPDATE ${INDEX_META_TABLE} SET status = 'complete' WHERE version = $1`, [version]);
  await writer.query(`DELETE FROM ${INDEX_LISTS_TABLE} WHERE version < $1`, [version]);
  await writer.query(`DELETE FROM ${INDEX_META_TABLE} WHERE version < $1`, [version]);
  if (deltaCut > 0) await writer.query(`DELETE FROM ${INDEX_DELTA_TABLE} WHERE seq <= $1`, [deltaCut]);
  const { rows: [size] } = await writer.query(`SELECT pg_size_pretty(pg_total_relation_size('${INDEX_LISTS_TABLE}')) AS size`);
  await writer.end();
  log(`Version ${version} complete (${size.size} in ${INDEX_LISTS_TABLE}).`);
}

async function measure({ log }) {
  const { getPool } = await import('../../../server/db/pool.js');
  const { startLoadingSpanIndex, probeOrder, INDEX_META_TABLE } = await import('../../../pipeline/stages/wiki_searcher/spanIndex.js');
  const { embedQueries } = await import('../../../pipeline/stages/wiki_searcher/arcticEmbeddings.js');
  const { searchSpans } = await import('../../../pipeline/stages/wiki_searcher/spanSearch.js');
  const { CLAIM_TERMS } = await import('./evalQueries.js');
  const pool = getPool();

  let start = Date.now();
  const index = await startLoadingSpanIndex({ log });
  const memory = process.memoryUsage();
  log(`Loaded version ${index.version} in ${((Date.now() - start) / 1000).toFixed(0)} s: ${index.spans.toLocaleString()} spans; process holds ${(memory.rss / 1e9).toFixed(2)} GB (${(memory.arrayBuffers / 1e9).toFixed(2)} GB in arrays).`);
  const { rows: [{ evaluation }] } = await pool.query(`SELECT evaluation FROM ${INDEX_META_TABLE} WHERE version = $1`, [index.version]);
  const { queries, exact } = evaluation;

  // Clustering alone: how many of the exact top 10 sit in the lists probed, ranked as the site
  // ranks them (by the plain dot product) and by the distance spans were filed by (nearest centroid).
  const sizes = Array.from({ length: index.lists }, (_, l) => index.listOffsets[l + 1] - index.listOffsets[l]);
  console.log(`\nList sizes: ${sizeSummary(sizes)}.`);
  const listOf = new Map(exact.flat().map((item) => [item.id, -1]));
  for (let l = 0; l < index.lists; l++) {
    for (let i = index.listOffsets[l]; i < index.listOffsets[l + 1]; i++) if (listOf.has(index.ids[i])) listOf.set(index.ids[i], l);
  }
  const vectors = await embedQueries(queries);
  const rankings = vectors.map((vector) => {
    const { order, dots } = probeOrder(index, vector);
    return { dot: order, nearest: [...order].sort((a, b) => dots[b] - index.listNorms[b] / 2 - (dots[a] - index.listNorms[a] / 2)) };
  });
  console.log('Share of the exact top 10 in the probed lists (nearest-centroid order / dot-product order):');
  const coverage = [];
  for (const probes of [16, 32, 64, 128, 256]) {
    const row = { probes };
    for (const key of ['nearest', 'dot']) {
      let hits = 0;
      let scanned = 0;
      rankings.forEach((ranking, q) => {
        const probed = new Set(ranking[key].slice(0, probes));
        hits += exact[q].filter((item) => probed.has(listOf.get(item.id))).length / exact[q].length;
        for (const l of probed) scanned += sizes[l];
      });
      row[key] = hits / queries.length;
      row[`${key}SpansScanned`] = scanned / queries.length;
    }
    coverage.push(row);
    console.log(`  probes ${String(probes).padStart(3)}: ${row.nearest.toFixed(3)} / ${row.dot.toFixed(3)}   (spans scanned per term: ${Math.round(row.nearestSpansScanned).toLocaleString()} / ${Math.round(row.dotSpansScanned).toLocaleString()})`);
  }

  // Quality: the site's search against the exact top 10, re-ranking 200 with no time limit (speed is measured below).
  console.log(`\nQuality over ${queries.length} queries (exact top-${K} mean similarity ${(exact.reduce((s, top) => s + top.reduce((a, b) => a + b.score, 0) / top.length, 0) / exact.length).toFixed(3)}): recall@${K} / similarity lost`);
  const quality = [];
  for (const probes of [16, 32, 64, 128, 256]) {
    const timings = {};
    const t = Date.now();
    const results = await searchSpans(queries, { limit: K, probes, rerank: 200, budgetMs: 600_000, timings });
    let recall = 0;
    let lost = 0;
    results.forEach((spans, i) => {
      const reference = new Set(exact[i].map((item) => item.id));
      recall += spans.filter((span) => reference.has(span.id)).length / K;
      lost += exact[i].reduce((s, item) => s + item.score, 0) / exact[i].length - spans.reduce((s, span) => s + span.score, 0) / Math.max(1, spans.length);
    });
    const row = { probes, recall: recall / queries.length, lost: lost / queries.length, indexMsPerTerm: timings.indexMs / queries.length };
    quality.push(row);
    console.log(`  probes ${String(probes).padStart(3)}: ${row.recall.toFixed(3)} / ${row.lost.toFixed(4)}   (index search ${row.indexMsPerTerm.toFixed(0)} ms per term; ${((Date.now() - t) / 1000).toFixed(1)} s for all ${queries.length})`);
  }

  // Speed: each claim's terms in one call, as a pipeline run makes it, with the site's defaults (time budget included).
  console.log('\nSpeed per claim (the site\'s defaults): total = embed + index + re-rank fetch + text fetch');
  const speed = [];
  for (const terms of CLAIM_TERMS) {
    const timings = {};
    start = performance.now();
    await searchSpans(terms, { limit: 30, timings });
    const row = { terms: terms.length, totalMs: performance.now() - start, ...timings };
    speed.push(row);
    console.log(
      `  ${String(terms.length).padStart(2)} terms: ${(row.totalMs / 1000).toFixed(2)} s = embed ${(row.embedMs / 1000).toFixed(2)} + index ${(row.indexMs / 1000).toFixed(2)} + re-rank ${(row.rerankMs / 1000).toFixed(2)} (${row.reranked}/${row.rerankRequested} fetched) + text ${(row.fetchMs / 1000).toFixed(2)}`
    );
  }
  start = performance.now();
  const together = await Promise.all(CLAIM_TERMS.slice(0, 2).map(async (terms) => {
    const timings = {};
    const t = performance.now();
    await searchSpans(terms, { limit: 30, timings });
    return { totalMs: performance.now() - t, reranked: timings.reranked, requested: timings.rerankRequested };
  }));
  console.log(`  two claims at once: ${together.map((r) => `${(r.totalMs / 1000).toFixed(2)} s (${r.reranked}/${r.requested} re-ranked)`).join(', ')}`);

  console.log(`\nSPAN_INDEX_RESULT ${JSON.stringify({ version: index.version, spans: index.spans, rssGb: memory.rss / 1e9, coverage, quality, speed, together })}`);
  await pool.end();
  process.exit(0);
}

if (isMainThread) {
  main().catch((error) => {
    console.error(`Failed: ${error.stack || error.message}`);
    process.exit(1);
  });
} else {
  workerMain();
}
