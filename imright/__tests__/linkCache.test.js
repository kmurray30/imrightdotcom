import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isCacheableResult, isWorkingLink } from '../scripts/link-cache.js';

test('working links are the ones the citation step keeps', () => {
  assert.equal(isWorkingLink({ linkStatus: 'probably_valid' }), true);
  assert.equal(isWorkingLink({ linkStatus: 'whitelisted' }), true);
  assert.equal(isWorkingLink({ linkStatus: 'invalid', issueType: 'http_404' }), false);
  assert.equal(isWorkingLink({ linkStatus: 'forbidden', issueType: 'http_403' }), false);
});

test('verdicts are cached; passing problems are not', () => {
  const cacheable = [
    { linkStatus: 'probably_valid', issueType: null },
    { linkStatus: 'probably_valid', issueType: 'redirect' },
    { linkStatus: 'invalid', issueType: 'http_404' },
    { linkStatus: 'invalid', issueType: 'http_410' },
    { linkStatus: 'invalid', issueType: 'redirect_to_home' },
    { linkStatus: 'invalid', issueType: 'dns_failed' },
    { linkStatus: 'forbidden', issueType: 'http_403' },
  ];
  const notCacheable = [
    { linkStatus: 'whitelisted', issueType: null },
    { linkStatus: 'timeout', issueType: 'connection_timeout' },
    { linkStatus: 'invalid', issueType: 'http_429' },
    { linkStatus: 'invalid', issueType: 'http_5xx' },
    { linkStatus: 'invalid', issueType: 'connection_failed' },
  ];
  for (const result of cacheable) assert.equal(isCacheableResult(result), true, JSON.stringify(result));
  for (const result of notCacheable) assert.equal(isCacheableResult(result), false, JSON.stringify(result));
});
