/**
 * The span search index the app holds in RAM: IVF-PQ over every cited
 * span's 256-dim arctic vector (wiki_citation_spans.embedding). Built
 * offline by scripts/build-span-index.js and stored in Postgres
 * (wiki_span_index_meta, wiki_span_index_lists), from where the app loads
 * it at startup.
 *
 * - IVF: each span is filed under the nearest of `lists` coarse centroids;
 *   a search scans only the `probes` lists nearest the query.
 * - PQ (pq.js): each span is stored as `m` one-byte codes of its residual
 *   (its vector minus its list's centroid). The score q·v = q·centroid +
 *   q·residual, so one lookup table per query serves every list.
 * About 36 bytes per span (codes + a 4-byte span id): ~2.1 GB for 59M.
 * Scores are approximate; spanSearch.js re-ranks the best ones by the
 * exact stored vectors.
 *
 * Arrays are stored as raw little-endian bytes (what typed arrays hold on
 * every platform Node runs on here).
 */
import { encode, centroidNorms, buildLut, TopK } from './pq.js';
import { createCopyReader, eachRow } from './spanCopy.js';

export const INDEX_META_TABLE = 'wiki_span_index_meta';
export const INDEX_LISTS_TABLE = 'wiki_span_index_lists';

export const INDEX_TABLES_SQL = [
  `CREATE TABLE IF NOT EXISTS ${INDEX_META_TABLE} (
    version     INT PRIMARY KEY,
    status      TEXT NOT NULL,            -- 'building' | 'complete'
    built_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    spans       BIGINT NOT NULL,
    lists       INT NOT NULL,
    dims        INT NOT NULL,
    m           INT NOT NULL,
    centroids   BYTEA NOT NULL,           -- float32 lists × dims
    codebooks   BYTEA NOT NULL,           -- float32 m × 256 × (dims/m)
    list_sizes  BYTEA NOT NULL,           -- uint32 per list
    evaluation  JSONB                     -- queries and their exact top 10, for check runs
  )`,
  `CREATE TABLE IF NOT EXISTS ${INDEX_LISTS_TABLE} (
    version  INT NOT NULL,
    list_id  INT NOT NULL,
    ids      BYTEA NOT NULL,              -- uint32 span ids
    codes    BYTEA NOT NULL,              -- m bytes per span, same order
    PRIMARY KEY (version, list_id)
  )`,
  // Codes don't compress; skip the attempt on write and the decompression on every load.
  `ALTER TABLE ${INDEX_LISTS_TABLE} ALTER COLUMN ids SET STORAGE EXTERNAL`,
  `ALTER TABLE ${INDEX_LISTS_TABLE} ALTER COLUMN codes SET STORAGE EXTERNAL`,
];

const LOAD_BATCH_LISTS = 64;

/** Typed-array view of a byte slice (copied, so it is aligned and owns its memory). */
function typed(Type, bytes) {
  const copy = new Uint8Array(bytes.length);
  copy.set(bytes);
  return new Type(copy.buffer);
}

/** Index of the nearest centroid to vector[offset ..]: max of v·c − |c|²/2, the same order as min |v − c|². */
export function nearestList(centroids, norms, lists, dims, vector, offset = 0) {
  let best = 0;
  let bestScore = -Infinity;
  for (let l = 0; l < lists; l++) {
    let dot = 0;
    const base = l * dims;
    for (let d = 0; d < dims; d++) dot += vector[offset + d] * centroids[base + d];
    const score = dot - norms[l] / 2;
    if (score > bestScore) {
      bestScore = score;
      best = l;
    }
  }
  return best;
}

/** Squared norm of each coarse centroid. */
export function listNorms(centroids, lists, dims) {
  const norms = new Float32Array(lists);
  for (let l = 0; l < lists; l++) {
    let sum = 0;
    for (let d = 0; d < dims; d++) sum += centroids[l * dims + d] ** 2;
    norms[l] = sum;
  }
  return norms;
}

/** PQ code of vector[offset ..] minus centroid `list`, written to codes[codesOffset ..]; `scratch` holds dims floats. */
export function encodeResidual(index, vector, offset, list, scratch, codes, codesOffset) {
  const { centroids, dims, m, codebooks, codeNorms } = index;
  for (let d = 0; d < dims; d++) scratch[d] = vector[offset + d] - centroids[list * dims + d];
  encode(scratch, 0, codebooks, codeNorms, dims, m, codes, codesOffset);
}

/**
 * An index object from its parts. `listOffsets` has lists + 1 entries;
 * list l's spans are ids/codes entries [listOffsets[l], listOffsets[l+1]).
 */
export function makeIndex({ version = 0, lists, dims, m, centroids, codebooks, listOffsets, ids, codes }) {
  return {
    version, lists, dims, m, centroids, codebooks, listOffsets, ids, codes,
    codeNorms: centroidNorms(codebooks, dims, m),
    listNorms: listNorms(centroids, lists, dims),
    spans: listOffsets[lists],
  };
}

/**
 * Lists in the order a query should probe them: nearest centroid first by
 * the same distance spans were filed by (q·c − |c|²/2, see nearestList), so
 * the first list is the cell the query itself falls in. Also returns q·c per
 * list, the coarse part of every score in it.
 */
export function probeOrder(index, query) {
  const { lists, dims, centroids, listNorms: norms } = index;
  const dots = new Float64Array(lists);
  const keys = new Float64Array(lists);
  for (let l = 0; l < lists; l++) {
    let dot = 0;
    const base = l * dims;
    for (let d = 0; d < dims; d++) dot += query[d] * centroids[base + d];
    dots[l] = dot;
    keys[l] = dot - norms[l] / 2;
  }
  const order = Array.from({ length: lists }, (_, l) => l).sort((a, b) => keys[b] - keys[a]);
  return { order, dots };
}

/**
 * The `candidates` best spans for a unit query vector by approximate score,
 * scanning its `probes` nearest lists: [{ id, score }], best first.
 */
export function searchIndex(index, query, { probes, candidates }) {
  const { lists, dims, m, listOffsets, ids, codes } = index;
  const { order, dots: listScores } = probeOrder(index, query);
  const lut = buildLut(query, index.codebooks, dims, m);
  const top = new TopK(candidates);
  for (let p = 0; p < Math.min(probes, lists); p++) {
    const list = order[p];
    const base = listScores[list];
    for (let i = listOffsets[list]; i < listOffsets[list + 1]; i++) {
      let score = base;
      const c = i * m;
      for (let s = 0; s < m; s++) score += lut[s * 256 + codes[c + s]];
      if (score > top.floor) top.push(score, ids[i]);
    }
  }
  return top.sorted().map(({ score, id }) => ({ id, score }));
}

/**
 * Reads the newest complete index from Postgres into memory. Lists are
 * fetched LOAD_BATCH_LISTS at a time by binary COPY (retried on a dropped
 * connection) into arrays sized up front from the stored list sizes.
 */
export async function loadSpanIndex({ connectionString = process.env.DATABASE_URL, log = console.log } = {}) {
  const reader = createCopyReader({ connectionString, log });
  try {
    const { rows: [meta] } = await reader.query(
      `SELECT version, spans, lists, dims, m, centroids, codebooks, list_sizes FROM ${INDEX_META_TABLE}
       WHERE status = 'complete' ORDER BY version DESC LIMIT 1`
    );
    if (!meta) throw new Error(`no complete span index in ${INDEX_META_TABLE}; run wiki_searcher/scripts/build-span-index.js`);
    const { version, lists, dims, m } = meta;
    const sizes = typed(Uint32Array, meta.list_sizes);
    const listOffsets = new Uint32Array(lists + 1);
    for (let l = 0; l < lists; l++) listOffsets[l + 1] = listOffsets[l] + sizes[l];
    const total = listOffsets[lists];
    const ids = new Uint32Array(total);
    const codes = new Uint8Array(total * m);
    for (let start = 0; start < lists; start += LOAD_BATCH_LISTS) {
      const buffer = await reader.copyAll(
        `COPY (SELECT list_id, ids, codes FROM ${INDEX_LISTS_TABLE} WHERE version = ${Number(version)} AND list_id >= ${start} AND list_id < ${start + LOAD_BATCH_LISTS} ORDER BY list_id) TO STDOUT (FORMAT binary)`
      );
      eachRow(buffer, ([[listOffset], [idsOffset, idsLength], [codesOffset, codesLength]]) => {
        const list = buffer.readInt32BE(listOffset);
        if (idsLength !== sizes[list] * 4 || codesLength !== sizes[list] * m) throw new Error(`span index list ${list} has the wrong size`);
        ids.set(typed(Uint32Array, buffer.subarray(idsOffset, idsOffset + idsLength)), listOffsets[list]);
        codes.set(buffer.subarray(codesOffset, codesOffset + codesLength), listOffsets[list] * m);
      });
    }
    return makeIndex({ version, lists, dims, m, centroids: typed(Float32Array, meta.centroids), codebooks: typed(Float32Array, meta.codebooks), listOffsets, ids, codes });
  } finally {
    await reader.end();
  }
}

// The app's copy: loaded once in the background, retried until it succeeds.
let loaded = null;
let loading = null;
const RETRY_MS = 60_000;

/** Starts loading the index (once) and resolves when it is in memory. */
export function startLoadingSpanIndex({ log = console.error } = {}) {
  if (!loading) {
    loading = (async () => {
      for (;;) {
        const start = Date.now();
        try {
          log('[span-index] loading...');
          loaded = await loadSpanIndex({ log });
          log(`[span-index] loaded version ${loaded.version}: ${loaded.spans.toLocaleString()} spans, ${loaded.lists} lists, in ${((Date.now() - start) / 1000).toFixed(0)} s`);
          return loaded;
        } catch (error) {
          log(`[span-index] load failed (${error.message}); retrying in ${RETRY_MS / 1000}s`);
          await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
        }
      }
    })();
  }
  return loading;
}

/** The loaded index, or null while it is still loading. */
export function getSpanIndex() {
  return loaded;
}
