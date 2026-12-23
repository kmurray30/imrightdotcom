import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanHeadline } from '../index.js';

test('real headlines are kept, even starting with "I" or saying "headline"', () => {
  for (const h of [
    'I Was Right About Cereal, and the Soup Industry Knows It',
    'The Headline They Buried: The Moon Is Cheese',
    'In Every Restaurant, a Rat Is Steering the Chef',
  ]) assert.equal(cleanHeadline(h), h);
});

test('refusals and notes about the task are not headlines', () => {
  for (const h of ["I can't write that headline", "Sorry, I won't help with this", 'Here is a headline: Cats Lay Eggs', "I'm sorry, but this claim is false", 'two\nlines']) {
    assert.equal(cleanHeadline(h), null, h);
  }
});

test('quotes around the whole headline go, one that belongs to it stays', () => {
  assert.equal(cleanHeadline('"Cats Lay Eggs"'), 'Cats Lay Eggs');
  assert.equal(cleanHeadline("So Much for 'Precious'"), "So Much for 'Precious'");
});
