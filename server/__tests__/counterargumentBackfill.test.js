import { test } from 'node:test';
import assert from 'node:assert/strict';
import { counterargumentsComplete } from '../data/counterargument-backfill.js';

// Which articles' RealityCheck alerts get made again (server/data/counterargument-backfill.js).
const sections = [{ heading: 'A', paragraphs: ['one'] }, { heading: 'B', paragraphs: ['two'] }];
const alert = (type) => ({ type, blurb: 'b', analysis: 'a' });

test('alerts with a kind of error for every section are complete', () => {
  assert.equal(counterargumentsComplete({ sections, counterarguments: [alert('Cherry-Picking'), alert('False Cause')] }), true);
});

test('missing, short, or older alerts (no kind of error) are not', () => {
  assert.equal(counterargumentsComplete({ sections }), false);
  assert.equal(counterargumentsComplete({ sections, counterarguments: [alert('Cherry-Picking')] }), false);
  assert.equal(counterargumentsComplete({ sections, counterarguments: [{ blurb: 'b', analysis: 'a' }, alert('X')] }), false);
  assert.equal(counterargumentsComplete({ sections, counterarguments: [alert(' '), alert('X')] }), false);
});

test('a section that checks out (no kind of error) is complete', () => {
  const clean = { verdict: 'clean', type: '', blurb: 'Yep.', analysis: 'a' };
  assert.equal(counterargumentsComplete({ sections, counterarguments: [clean, alert('X')] }), true);
});
