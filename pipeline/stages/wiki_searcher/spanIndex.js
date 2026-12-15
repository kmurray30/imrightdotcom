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
 *
 * Between builds, server/wiki-refresh/ keeps the index current: spans it
 * adds and removes are logged in wiki_span_index_delta, applied to the
 * loaded index as they happen (addToIndex, removeFromIndex), and replayed
 * on top of the built index at every load (syncDelta). A build folds the
 * log in and deletes the part it covered.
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

export const INDEX_DELTA_TABLE = 'wiki_span_index_delta';

/** An append-only log, replayed in seq order. */
export const INDEX_DELTA_SQL = [
  `CREATE TABLE IF NOT EXISTS ${INDEX_DELTA_TABLE} (
    seq         BIGSERIAL PRIMARY KEY,
    span_id     BIGINT NOT NULL,
    version     INT NOT NULL,             -- the index version list_id and codes were computed for
    list_id     INT,                      -- NULL: the span was removed
    codes       BYTEA,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
  )`,
];

/**
 * Advisory lock taken by every transaction that writes the delta log, so a
 * build can take it briefly and read a seq that no uncommitted write is
 * below.
 */
export const DELTA_WRITE_LOCK = 72_011_301;

const LOAD_BATCH_LISTS = 64;
const DELTA_PAGE = 50_000;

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
    // Changes since the build: spans added per list, and a bitmap of removed span ids.
    delta: { buckets: new Array(lists).fill(null), removed: new Uint8Array(0), lastSeq: 0, added: 0, removedCount: 0 },
  };
}

/** The list and PQ code a unit vector is filed under in `index`. */
export function encodeSpan(index, vector) {
  const list = nearestList(index.centroids, index.listNorms, index.lists, index.dims, vector, 0);
  const codes = new Uint8Array(index.m);
  encodeResidual(index, vector, 0, list, new Float32Array(index.dims), codes, 0);
  return { list, codes };
}

/** Adds span `id` to `list` of the loaded index. */
export function addToIndex(index, id, list, codes) {
  const { delta, m } = index;
  let bucket = delta.buckets[list];
  if (!bucket) bucket = delta.buckets[list] = { ids: new Uint32Array(8), codes: new Uint8Array(8 * m), size: 0 };
  if (bucket.size === bucket.ids.length) {
    const grownIds = new Uint32Array(bucket.size * 2);
    grownIds.set(bucket.ids);
    const grownCodes = new Uint8Array(bucket.size * 2 * m);
    grownCodes.set(bucket.codes);
    bucket.ids = grownIds;
    bucket.codes = grownCodes;
  }
  bucket.ids[bucket.size] = id;
  bucket.codes.set(codes, bucket.size * m);
  bucket.size++;
  delta.added++;
}

/** Drops span `id` from search results (it stays in its list, skipped). */
export function removeFromIndex(index, id) {
  const { delta } = index;
  const byte = id >>> 3;
  if (byte >= delta.removed.length) {
    const grown = new Uint8Array(Math.max(byte + 1, Math.ceil(delta.removed.length * 1.5)));
    grown.set(delta.removed);
    delta.removed = grown;
  }
  const bit = 1 << (id & 7);
  if (!(delta.removed[byte] & bit)) {
    delta.removed[byte] |= bit;
    delta.removedCount++;
  }
}

function isRemoved(removed, id) {
  const byte = id >>> 3;
  return byte < removed.length && (removed[byte] & (1 << (id & 7))) !== 0;
}

/**
 * Lists in the order a query should probe them: highest q·c first. (Ranking
 * by the distance spans were filed by, q·c − |c|²/2, was measured on the
 * full index and found less of the exact top 10: 0.755 vs 0.857 at 64
 * probes.) Also returns q·c per list, the coarse part of every score in it.
 */
export function probeOrder(index, query) {
  const { lists, dims, centroids } = index;
  const dots = new Float64Array(lists);
  for (let l = 0; l < lists; l++) {
    let dot = 0;
    const base = l * dims;
    for (let d = 0; d < dims; d++) dot += query[d] * centroids[base + d];
    dots[l] = dot;
  }
  const order = Array.from({ length: lists }, (_, l) => l).sort((a, b) => dots[b] - dots[a]);
  return { order, dots };
}

/**
 * The `candidates` best spans for a unit query vector by approximate score,
 * scanning its `probes` nearest lists: [{ id, score }], best first.
 */
export function searchIndex(index, query, { probes, candidates }) {
  const { lists, dims, m, listOffsets, ids, codes } = index;
  const { buckets, removed } = index.delta;
  const { order, dots: listScores } = probeOrder(index, query);
  const lut = buildLut(query, index.codebooks, dims, m);
  const top = new TopK(candidates);
  const scan = (listIds, listCodes, from, to, base) => {
    for (let i = from; i < to; i++) {
      let score = base;
      const c = i * m;
      for (let s = 0; s < m; s++) score += lut[s * 256 + listCodes[c + s]];
      if (score > top.floor && !isRemoved(removed, listIds[i])) top.push(score, listIds[i]);
    }
  };
  for (let p = 0; p < Math.min(probes, lists); p++) {
    const list = order[p];
    scan(ids, codes, listOffsets[list], listOffsets[list + 1], listScores[list]);
    const bucket = buckets[list];
    if (bucket) scan(bucket.ids, bucket.codes, 0, bucket.size, listScores[list]);
  }
  // A span added after a build that already had it is in both the built lists and the delta.
  const seen = new Set();
  const results = [];
  for (const { score, id } of top.sorted()) {
    if (seen.has(id)) continue;
    seen.add(id);
    results.push({ id, score });
  }
  return results;
}

/** Unit vectors of stored spans by id (a span deleted since is missing from the map). */
async function storedVectors(query, spanIds) {
  const vectors = new Map();
  for (let start = 0; start < spanIds.length; start += 1000) {
    const { rows } = await query(
      'SELECT id, embedding::text AS embedding FROM wiki_citation_spans WHERE id = ANY($1::bigint[])',
      [spanIds.slice(start, start + 1000)]
    );
    for (const row of rows) vectors.set(Number(row.id), Float32Array.from(JSON.parse(row.embedding)));
  }
  return vectors;
}

/**
 * Applies the delta log's rows past index.delta.lastSeq to the index. Adds
 * computed for another index version (logged while a build ran) are encoded
 * again from the stored vector. `query(sql, params)` resolves to { rows }.
 * Returns how many rows were applied.
 */
export async function syncDelta(index, query) {
  const { rows: [{ table }] } = await query('SELECT to_regclass($1)::text AS table', [INDEX_DELTA_TABLE]);
  if (!table) return 0;
  let applied = 0;
  for (;;) {
    const { rows } = await query(
      `SELECT seq, span_id, version, list_id, codes FROM ${INDEX_DELTA_TABLE} WHERE seq > $1 ORDER BY seq LIMIT ${DELTA_PAGE}`,
      [index.delta.lastSeq]
    );
    if (rows.length === 0) return applied;
    const stale = rows.filter((row) => row.list_id !== null && row.version !== index.version).map((row) => row.span_id);
    const vectors = stale.length > 0 ? await storedVectors(query, stale) : null;
    for (const row of rows) {
      const id = Number(row.span_id);
      if (row.list_id === null) removeFromIndex(index, id);
      else if (row.version === index.version) addToIndex(index, id, row.list_id, row.codes);
      else if (vectors.has(id)) {
        const { list, codes } = encodeSpan(index, vectors.get(id));
        addToIndex(index, id, list, codes);
      }
      index.delta.lastSeq = Number(row.seq);
    }
    applied += rows.length;
  }
}

/**
 * Logs spans added ([{ id, list, codes }] from encodeSpan) and removed (ids)
 * inside the caller's open transaction. After it commits, apply them with
 * applyDelta(index, change, the returned seq).
 */
export async function writeDelta(client, index, { added = [], removed = [] }) {
  if (added.length + removed.length === 0) return null;
  await client.query('SELECT pg_advisory_xact_lock($1)', [DELTA_WRITE_LOCK]);
  const { rows: [{ seq }] } = await client.query(
    `WITH written AS (
       INSERT INTO ${INDEX_DELTA_TABLE} (span_id, version, list_id, codes)
       SELECT span_id, $2, list_id, codes FROM unnest($1::bigint[], $3::int[], $4::bytea[]) AS t(span_id, list_id, codes)
       RETURNING seq
     ) SELECT max(seq) AS seq FROM written`,
    [
      [...added.map((span) => span.id), ...removed],
      index.version,
      [...added.map((span) => span.list), ...removed.map(() => null)],
      [...added.map((span) => Buffer.from(span.codes)), ...removed.map(() => null)],
    ]
  );
  return Number(seq);
}

/** Applies a committed writeDelta() change to the loaded index. */
export function applyDelta(index, { added = [], removed = [] }, seq) {
  for (const span of added) addToIndex(index, span.id, span.list, span.codes);
  for (const id of removed) removeFromIndex(index, id);
  if (seq > index.delta.lastSeq) index.delta.lastSeq = seq;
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
    if (!meta) throw new Error(`no complete span index in ${INDEX_META_TABLE}; run tools/wiki-index/scripts/build-span-index.js`);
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
    const index = makeIndex({ version, lists, dims, m, centroids: typed(Float32Array, meta.centroids), codebooks: typed(Float32Array, meta.codebooks), listOffsets, ids, codes });
    await syncDelta(index, reader.query);
    return index;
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
          const { added, removedCount } = loaded.delta;
          log(`[span-index] loaded version ${loaded.version}: ${loaded.spans.toLocaleString()} spans (+${added.toLocaleString()} −${removedCount.toLocaleString()} since), ${loaded.lists} lists, in ${((Date.now() - start) / 1000).toFixed(0)} s`);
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
