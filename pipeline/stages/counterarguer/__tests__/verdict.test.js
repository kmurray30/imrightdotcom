import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toCounterargument } from '../index.js';

// A section that checks out comes back as a clean alert (shown green).
test('a clean verdict is marked clean and has no kind of error', () => {
  const item = toCounterargument({ verdict: 'Clean', type: 'Whatever', blurb: 'Yep, true.', analysis: 'Solid.' });
  assert.deepEqual(item, { type: '', blurb: 'Yep, true.', analysis: 'Solid.', verdict: 'clean' });
});

test('anything else is an ordinary alert', () => {
  assert.deepEqual(toCounterargument({ verdict: 'bs', type: 'Cherry-Picking', blurb: 'b', analysis: 'a' }), {
    type: 'Cherry-Picking',
    blurb: 'b',
    analysis: 'a',
  });
  assert.deepEqual(toCounterargument({ type: 'Strawman', blurb: 'b', analysis: 'a' }), { type: 'Strawman', blurb: 'b', analysis: 'a' });
});
