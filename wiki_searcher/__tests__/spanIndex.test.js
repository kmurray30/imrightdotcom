import { describe, test } from 'node:test';
import assert from 'node:assert';
import { kmeans, trainPq, decode, normalizedPrefix, rng } from '../pq.js';
import { nearestList, listNorms, encodeResidual, makeIndex, searchIndex, probeOrder } from '../spanIndex.js';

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

  test('the first list probed is the one the query would be filed under', () => {
    for (let i = 0; i < 50; i++) {
      const vector = vectors.subarray(i * dims, (i + 1) * dims);
      assert.strictEqual(probeOrder(index, vector).order[0], nearestList(centroids, norms, lists, dims, vector));
    }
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
