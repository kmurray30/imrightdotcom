import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tooManyRuns } from '../auth/run-limits.js';

const ask = (options) => tooManyRuns({ suspectedAbuse: false, countToday: async () => 0, enforce: true, maxPerDay: 10, ...options });

test('an article is refused over the hourly limit or the sitewide daily one, and only on the live site', async () => {
  assert.equal(await ask({}), null);
  assert.equal((await ask({ suspectedAbuse: true })).code, 'too_many_runs');
  assert.equal((await ask({ countToday: async () => 10 })).code, 'site_busy');
  assert.equal(await ask({ suspectedAbuse: true, enforce: false }), null);
});

test('a count that fails stops nobody', async () => {
  assert.equal(await ask({ countToday: async () => { throw new Error('database away'); } }), null);
});
