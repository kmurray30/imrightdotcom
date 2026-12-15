import { describe, test } from 'node:test';
import assert from 'node:assert';
import { kmeans, trainPq, decode, normalizedPrefix, rng } from '../pq.js';
import {
  nearestList, listNorms, encodeResidual, makeIndex, searchIndex, probeOrder,
  encodeSpan, addToIndex, removeFromIndex, applyDelta, syncDelta,
} from '../spanIndex.js';

// A small index built the way build-span-index.js builds the real one: coarse k-means,
// PQ codebooks on the residuals, every vector filed under its nearest list.
const dims = 16;
const m = 4;
const lists = 8;
const n = 3000;
const random = rng(21);
const topics = Array.from({ length: lists }, () => Array.from({ length: dims }, () => random() * 2 - 1));
const vectors = new Float32Array(n * dims);
for (let i = 0; i < n; i++) {
  const topic = topics[i % lists];
  normalizedPrefix(Float32Array.from(topic, (v) => v + (random() * 2 - 1) * 0.6), 0, dims, vectors, i * dims);
}
const centroids = kmeans(vectors, n, dims, 0, dims, lists, { iterations: 10, seed: 2 });
const norms = listNorms(centroids, lists, dims);
const assignment = Int32Array.from({ length: n }, (_, i) => nearestList(centroids, norms, lists, dims, vectors, i * dims));
const residuals = new Float32Array(n * dims);
for (let i = 0; i < n; i++) for (let d = 0; d < dims; d++) residuals[i * dims + d] = vectors[i * dims + d] - centroids[assignment[i] * dims + d];
const codebooks = trainPq(residuals, n, dims, m, { iterations: 8 });

const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => assignment[a] - assignment[b]);
const listOffsets = new Uint32Array(lists + 1);
for (const i of order) listOffsets[assignment[i] + 1]++;
for (let l = 0; l < lists; l++) listOffsets[l + 1] += listOffsets[l];
const ids = Uint32Array.from(order, (i) => 1000 + i); // span ids differ from row numbers
const codes = new Uint8Array(n * m);
const index = makeIndex({ lists, dims, m, centroids, codebooks, listOffsets, ids, codes });
const scratch = new Float32Array(dims);
order.forEach((i, position) => encodeResidual(index, vectors, i * dims, assignment[i], scratch, codes, position * m));

/** What the index's score should be for row `position`: query · (centroid + decoded residual). */
function approximate(query, position) {
  const i = order[position];
  const residual = decode(codes, position * m, codebooks, dims, m);
  let score = 0;
  for (let d = 0; d < dims; d++) score += query[d] * (centroids[assignment[i] * dims + d] + residual[d]);
  return score;
}

describe('span index', () => {
  const query = vectors.subarray(5 * dims, 6 * dims);

  test('scores equal the dot product with centroid + decoded residual', () => {
    for (const { id, score } of searchIndex(index, query, { probes: lists, candidates: 50 })) {
      const position = ids.indexOf(id);
      assert.ok(Math.abs(score - approximate(query, position)) < 1e-4, `id ${id}: ${score} vs ${approximate(query, position)}`);
    }
  });

  test('scanning every list returns exactly the brute-force top candidates', () => {
    const brute = Array.from({ length: n }, (_, position) => ({ id: ids[position], score: approximate(query, position) }))
      .sort((a, b) => b.score - a.score)
      .slice(0, 25)
      .map((item) => item.id);
    assert.deepStrictEqual(searchIndex(index, query, { probes: lists, candidates: 25 }).map((item) => item.id), brute);
  });

  test('probing only the nearest lists still finds the true neighbours of a clustered query', () => {
    const exactTop = Array.from({ length: n }, (_, i) => {
      let dot = 0;
      for (let d = 0; d < dims; d++) dot += query[d] * vectors[i * dims + d];
      return { id: 1000 + i, dot };
    })
      .sort((a, b) => b.dot - a.dot)
      .slice(0, 5)
      .map((item) => item.id);
    const found = new Set(searchIndex(index, query, { probes: 2, candidates: 100 }).map((item) => item.id));
    assert.ok(exactTop.every((id) => found.has(id)), 'the exact top 5 are among the candidates');
  });

  test('lists are probed by their dot product with the query, highest first', () => {
    const { order, dots } = probeOrder(index, query);
    for (let p = 1; p < lists; p++) assert.ok(dots[order[p - 1]] >= dots[order[p]]);
  });

  test('every vector is filed under its nearest list', () => {
    for (let i = 0; i < 50; i++) {
      let best = 0;
      let bestDistance = Infinity;
      for (let l = 0; l < lists; l++) {
        let distance = 0;
        for (let d = 0; d < dims; d++) distance += (vectors[i * dims + d] - centroids[l * dims + d]) ** 2;
        if (distance < bestDistance) [best, bestDistance] = [l, distance];
      }
      assert.strictEqual(assignment[i], best);
    }
  });
});

describe('span index changes since the build', () => {
  /** A fresh copy of the test index, so each test's changes are its own. */
  const fresh = () => makeIndex({ version: 3, lists, dims, m, centroids, codebooks, listOffsets, ids, codes });
  const unit = (seed) => {
    const r = rng(seed);
    const out = new Float32Array(dims);
    normalizedPrefix(Float32Array.from({ length: dims }, () => r() * 2 - 1), 0, dims, out);
    return out;
  };

  test('an added span is found by a query for its own vector, and scores like a built one', () => {
    const changed = fresh();
    const vector = unit(7);
    const { list, codes: spanCodes } = encodeSpan(changed, vector);
    assert.strictEqual(list, nearestList(centroids, norms, lists, dims, vector));
    applyDelta(changed, { added: [{ id: 99_999, list, codes: spanCodes }] }, 12);
    const [best] = searchIndex(changed, vector, { probes: 1, candidates: 5 });
    assert.strictEqual(best.id, 99_999);
    const residual = decode(spanCodes, 0, codebooks, dims, m);
    let expected = 0;
    for (let d = 0; d < dims; d++) expected += vector[d] * (centroids[list * dims + d] + residual[d]);
    assert.ok(Math.abs(best.score - expected) < 1e-4);
    assert.strictEqual(changed.delta.lastSeq, 12);
    assert.strictEqual(searchIndex(index, vector, { probes: 1, candidates: 5 })[0].id !== 99_999, true, 'the original index is untouched');
  });

  test('a removed span never comes back, whether it was built or added', () => {
    const changed = fresh();
    const query = vectors.subarray(9 * dims, 10 * dims);
    const before = searchIndex(changed, query, { probes: lists, candidates: 10 }).map((item) => item.id);
    removeFromIndex(changed, before[0]);
    removeFromIndex(changed, before[0]);
    assert.strictEqual(changed.delta.removedCount, 1);
    const after = searchIndex(changed, query, { probes: lists, candidates: 10 }).map((item) => item.id);
    assert.ok(!after.includes(before[0]));
    assert.deepStrictEqual(after.slice(0, 9), before.slice(1));

    const vector = unit(8);
    const { list, codes: spanCodes } = encodeSpan(changed, vector);
    addToIndex(changed, 5_000_000, list, spanCodes);
    removeFromIndex(changed, 5_000_000);
    assert.ok(!searchIndex(changed, vector, { probes: lists, candidates: 10 }).some((item) => item.id === 5_000_000));
  });

  test('a span in both the built lists and the changes is returned once', () => {
    const changed = fresh();
    const query = vectors.subarray(11 * dims, 12 * dims);
    const [best] = searchIndex(changed, query, { probes: lists, candidates: 10 });
    const position = ids.indexOf(best.id);
    const list = assignment[order[position]];
    addToIndex(changed, best.id, list, codes.subarray(position * m, (position + 1) * m));
    const found = searchIndex(changed, query, { probes: lists, candidates: 10 }).map((item) => item.id);
    assert.strictEqual(found.filter((id) => id === best.id).length, 1);
  });

  test('buckets grow past their first size', () => {
    const changed = fresh();
    const vector = unit(9);
    const { list, codes: spanCodes } = encodeSpan(changed, vector);
    for (let i = 0; i < 100; i++) addToIndex(changed, 200_000 + i, list, spanCodes);
    assert.strictEqual(changed.delta.buckets[list].size, 100);
    assert.strictEqual(changed.delta.added, 100);
    const found = new Set(searchIndex(changed, vector, { probes: 1, candidates: 100 }).map((item) => item.id));
    for (let i = 0; i < 100; i++) assert.ok(found.has(200_000 + i));
  });

  test('the log is replayed in order, re-encoding adds made for another version', async () => {
    const changed = fresh();
    const added = unit(10);
    const stale = unit(11);
    const { list, codes: spanCodes } = encodeSpan(changed, added);
    const builtId = ids[0];
    const log = [
      { seq: '1', span_id: '70000', version: 3, list_id: list, codes: Buffer.from(spanCodes) },
      { seq: '2', span_id: String(builtId), version: 3, list_id: null, codes: null },
      { seq: '3', span_id: '70001', version: 2, list_id: 0, codes: Buffer.alloc(m) }, // made for version 2
      { seq: '4', span_id: '70002', version: 2, list_id: 0, codes: Buffer.alloc(m) }, // deleted since
      { seq: '5', span_id: '70000', version: 3, list_id: null, codes: null },
    ];
    const fetched = [];
    const query = async (sql, params) => {
      if (sql.includes('to_regclass')) return { rows: [{ table: 'wiki_span_index_delta' }] };
      if (sql.includes('FROM wiki_span_index_delta')) return { rows: log.filter((row) => Number(row.seq) > params[0]).slice(0, 3) };
      if (sql.includes('FROM wiki_citation_spans')) {
        fetched.push(...params[0]);
        return { rows: params[0].includes('70001') ? [{ id: '70001', embedding: JSON.stringify(Array.from(stale)) }] : [] };
      }
      throw new Error(`unexpected query ${sql}`);
    };
    assert.strictEqual(await syncDelta(changed, query), 5);
    assert.strictEqual(changed.delta.lastSeq, 5);
    assert.deepStrictEqual(fetched, ['70001', '70002'], 'only the other version\'s adds are fetched');
    assert.ok(!searchIndex(changed, added, { probes: lists, candidates: 20 }).some((item) => item.id === 70000));
    assert.strictEqual(searchIndex(changed, stale, { probes: 1, candidates: 1 })[0].id, 70001);
    const query0 = vectors.subarray(0, dims);
    assert.ok(!searchIndex(changed, query0, { probes: lists, candidates: 50 }).some((item) => item.id === builtId));
    assert.strictEqual(await syncDelta(changed, query), 0, 'nothing new the second time');
  });

  test('no log table yet: nothing to apply', async () => {
    const changed = fresh();
    assert.strictEqual(await syncDelta(changed, async () => ({ rows: [{ table: null }] })), 0);
  });
});
