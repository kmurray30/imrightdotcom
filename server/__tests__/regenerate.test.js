import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeFailure, regenerateArticle, regenerationState, resumeRegenerations } from '../data/rerun.js';
import { activeRuns } from '../data/run-events.js';

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));
// A database with no regeneration rows, or the given ones.
const fakeDb = (rows = []) => ({ execute: async () => ({ rows }) });

test('an admin regeneration runs once at a time, under its own archive batch, and clears when done', async () => {
  const run = deferred();
  const calls = [];
  const rerun = (args) => {
    calls.push(args);
    return run.promise;
  };

  assert.ok(regenerateArticle({ articleId: 'a1', claimText: 'birds are not real', rerun }));
  assert.equal((await regenerationState('a1', fakeDb())).status, 'running');
  assert.equal(regenerateArticle({ articleId: 'a1', claimText: 'birds are not real', rerun }), false);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].claimText, 'birds are not real');
  assert.match(calls[0].batch, /^admin-regenerate-\d{4}-/);

  run.resolve(0.05);
  await tick();
  assert.equal(await regenerationState('a1', fakeDb()), null);
});

test('a failed regeneration says why, and can be tried again', async () => {
  const run = deferred();
  regenerateArticle({ articleId: 'a2', claimText: 'x', rerun: () => run.promise });
  run.reject(new Error('the rebuttal failed'));
  await tick();
  await tick();
  const state = await regenerationState('a2', fakeDb());
  assert.deepEqual({ status: state.status, error: state.error }, { status: 'failed', error: 'the rebuttal failed' });
  assert.ok(regenerateArticle({ articleId: 'a2', claimText: 'x', rerun: () => new Promise(() => {}) }));
  assert.equal((await regenerationState('a2', fakeDb())).status, 'running');
});

test("a regeneration this server isn't running is read from the database: after a restart, or from another page", async () => {
  const running = await regenerationState('a3', fakeDb([{ status: 'running', startedAt: '2026-12-16T08:53:03Z', error: null }]));
  assert.deepEqual(running, { status: 'running', startedAt: '2026-12-16T08:53:03Z' });
  const failed = await regenerationState(
    'a3',
    fakeDb([{ status: 'failed', startedAt: 't', error: 'XAI API error 403: ... has either used all available credits or reached its monthly spending limit.' }])
  );
  assert.equal(failed.error, 'The xAI account (the writer model) is out of credits or at its monthly spending limit.');
  assert.equal(await regenerationState('a3', fakeDb([{ status: 'done', startedAt: 't', error: null }])), null);
});

test('regenerations a restart cut off start again under their own batch; one cut off too often is marked failed', async () => {
  const started = [];
  const db = {
    execute: async () => ({
        rows: [
          { articleId: 'r1', batch: 'admin-regenerate-2026-12-16T08:53:03.000Z', claimText: 'the moon is a square', attempts: 1 },
          { articleId: 'r2', batch: 'admin-regenerate-2026-12-16T08:00:00.000Z', claimText: 'x', attempts: 3 },
        ],
    }),
  };
  const resumed = await resumeRegenerations({ db, regenerate: (args) => started.push(args) > 0 });
  assert.equal(resumed, 1);
  assert.deepEqual(started, [{ articleId: 'r1', claimText: 'the moon is a square', batch: 'admin-regenerate-2026-12-16T08:53:03.000Z' }]);
});

test('failures read as something to act on', () => {
  assert.equal(describeFailure(new Error('the rebuttal failed')), 'the rebuttal failed');
  assert.match(describeFailure(new Error('403 ... reached its monthly spending limit')), /out of credits/);
});

test('a regeneration streams its progress like a new article, then says the article is ready', async () => {
  const run = deferred();
  let callbacks;
  const runId = regenerateArticle({
    articleId: 'a4',
    claimText: 'x',
    runId: 'stream-a4',
    rerun: (args) => {
      callbacks = args;
      return run.promise;
    },
  });
  assert.equal(runId, 'stream-a4');
  assert.equal((await regenerationState('a4', fakeDb())).runId, 'stream-a4');
  callbacks.onProgress(1, 7, 'Generating bad-faith angles...');
  callbacks.onStepComplete(1, 7, 'Generating bad-faith angles...', {}, { count: 3 });
  run.resolve(0.01);
  await tick();
  const types = activeRuns.get('stream-a4').events.map((event) => event.type);
  assert.deepEqual(types, ['progress', 'stepComplete', 'ready', 'done']);
  assert.equal(activeRuns.get('stream-a4').events[2].url, '/a/a4');
});
