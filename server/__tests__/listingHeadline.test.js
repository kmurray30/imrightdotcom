import { test } from 'node:test';
import assert from 'node:assert/strict';
import { judgeHeadline } from '../../pipeline/curation/index.js';

test('a headline is only judged when its claim is listed and there is one', async () => {
  // Neither asks the editor (there is no key here to ask with).
  const hidden = { listed: false, reason: 'boring' };
  assert.equal(await judgeHeadline(hidden, 'Anything'), hidden);
  assert.equal(await judgeHeadline(null, 'Anything'), null);
  const listed = { listed: true, reason: 'fine' };
  assert.equal(await judgeHeadline(listed, null), listed);
});
