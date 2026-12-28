import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isQuiet, skipWhileQuiet, recordTrafficRequest, QUIET_AFTER_MS } from '../observability.js';

test('the server is quiet only after a while without a request', () => {
  recordTrafficRequest('page');
  assert.equal(isQuiet(Date.now() + QUIET_AFTER_MS - 1000), false);
  assert.equal(isQuiet(Date.now() + QUIET_AFTER_MS + 1000), true);
});

test('metric exports are skipped while quiet and resume after', () => {
  let quiet = false;
  let sent = 0;
  const results = [];
  const exporter = skipWhileQuiet({ export: (items, done) => { sent += 1; done({ code: 0 }); } }, () => quiet);
  exporter.export({}, (result) => results.push(result.code));
  quiet = true;
  exporter.export({}, (result) => results.push(result.code));
  assert.equal(sent, 1);
  quiet = false;
  exporter.export({}, (result) => results.push(result.code));
  assert.equal(sent, 2);
  assert.deepEqual(results, [0, 0, 0]);
});
