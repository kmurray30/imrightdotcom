import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkUrlsConcurrent } from '../index.js';

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const setup = () => {
  const stored = [];
  return {
    stored,
    options: {
      trustedResults: async () => new Map(),
      store: async (results) => stored.push(...results),
      check: async (url) => (await wait(url === 'slow' ? 200 : 1), { linkStatus: 'probably_valid', issueType: null, detail: null }),
    },
  };
};

test('a slow link is not waited for once enough good ones are in, and is still stored', async () => {
  const { stored, options } = setup();
  const results = await checkUrlsConcurrent(['a', 'b', 'slow'], { ...options, enough: 2, enoughAfterMs: 20 }, () => null);
  assert.deepEqual(results.map((r) => r.linkStatus), ['probably_valid', 'probably_valid', 'timeout']);
  assert.equal(stored.length, 0);
  await wait(250);
  assert.deepEqual(stored.map((r) => [r.url, r.linkStatus]), [['a', 'probably_valid'], ['b', 'probably_valid'], ['slow', 'probably_valid']]);
});

test('without enough good ones, every link is waited for', async () => {
  const { options } = setup();
  const results = await checkUrlsConcurrent(['a', 'slow'], { ...options, enough: 2, enoughAfterMs: 20 }, () => null);
  assert.deepEqual(results.map((r) => r.linkStatus), ['probably_valid', 'probably_valid']);
});
