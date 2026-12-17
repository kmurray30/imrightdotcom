import test from 'node:test';
import assert from 'node:assert/strict';
import { fallbackQueries } from '../image-cache.js';

test('fallback image terms: the subject words of the description, not its style words', () => {
  const description =
    'a simple cartoon-style diagram of the human digestive tract highlighting the colon where hydrogen sulfide gas is produced';
  assert.deepEqual(fallbackQueries(description, 'flatulence'), ['human digestive tract', 'human']);
});

test('fallback image terms: none without a description, and never the term already tried', () => {
  assert.deepEqual(fallbackQueries(undefined, 'pigeon'), []);
  assert.deepEqual(fallbackQueries('a grainy photo of a pigeon', 'pigeon'), []);
});
