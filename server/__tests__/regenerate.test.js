import { test } from 'node:test';
import assert from 'node:assert/strict';
import { regenerateArticle, regenerationState } from '../data/rerun.js';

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

test('an admin regeneration runs once at a time, under its own archive batch, and clears when done', async () => {
  const run = deferred();
  const calls = [];
  const rerun = (args) => {
    calls.push(args);
    return run.promise;
  };

  assert.equal(regenerateArticle({ articleId: 'a1', claimText: 'birds are not real', rerun }), true);
  assert.equal(regenerationState('a1').status, 'running');
  assert.equal(regenerateArticle({ articleId: 'a1', claimText: 'birds are not real', rerun }), false);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].claimText, 'birds are not real');
  assert.match(calls[0].batch, /^admin-regenerate-\d{4}-/);

  run.resolve(0.05);
  await tick();
  assert.equal(regenerationState('a1'), null);
});

test('a failed regeneration says why, and can be tried again', async () => {
  const run = deferred();
  regenerateArticle({ articleId: 'a2', claimText: 'x', rerun: () => run.promise });
  run.reject(new Error('the rebuttal failed'));
  await tick();
  await tick();
  assert.deepEqual(
    { status: regenerationState('a2').status, error: regenerationState('a2').error },
    { status: 'failed', error: 'the rebuttal failed' }
  );
  assert.equal(regenerateArticle({ articleId: 'a2', claimText: 'x', rerun: () => new Promise(() => {}) }), true);
  assert.equal(regenerationState('a2').status, 'running');
});
