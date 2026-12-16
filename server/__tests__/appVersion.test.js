import { test } from 'node:test';
import assert from 'node:assert/strict';
import { versionFromHtml } from '../app-version.js';

test("the build's version is its main script's hashed name", () => {
  const html = '<head><script type="module" crossorigin src="/assets/index-sXKBbPv2.js"></script></head>';
  assert.equal(versionFromHtml(html), 'index-sXKBbPv2.js');
});

test('no build script, no version', () => {
  assert.equal(versionFromHtml('<html><body>dev</body></html>'), null);
});
