import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import { systemPromptsFromDebugData, hashPrompt, currentSystemPrompts } from '../workshop/prompts.js';
import { diffPrompts, diffWords, countChangedWords } from '../../client/src/components/workshop/promptDiff.js';

test('systemPromptsFromDebugData reads each LLM stage\'s system message', () => {
  const debugData = {
    conspiratorRawInput: { anglesMessages: [{ role: 'system', content: 'C' }, { role: 'user', content: 'u' }] },
    tabloidRawInput: { messages: [{ role: 'system', content: 'T' }] },
    counterarguerRawInput: { topic: 'x', sections: [{ messages: [{ role: 'system', content: 'B' }] }] },
  };
  assert.deepEqual(systemPromptsFromDebugData(debugData), { 1: 'C', 5: 'T', 7: 'B' });
});

test('systemPromptsFromDebugData gives null for a stage with no saved system message', () => {
  const debugData = { tabloidRawInput: { messages: [{ role: 'user', content: 'not a system prompt' }] } };
  assert.deepEqual(systemPromptsFromDebugData(debugData), { 1: null, 5: null, 7: null });
  assert.deepEqual(systemPromptsFromDebugData(null), { 1: null, 5: null, 7: null });
});

test('hashPrompt is sha256 hex of the UTF-8 text, as the migration backfill computes it', () => {
  const text = 'Prompt — with “unicode”';
  assert.equal(hashPrompt(text), crypto.createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex'));
});

test('currentSystemPrompts reads every stage\'s prompt file, trimmed', () => {
  const prompts = currentSystemPrompts();
  for (const stage of [1, 5, 7]) {
    assert.ok(prompts[stage].length > 0);
    assert.equal(prompts[stage], prompts[stage].trim());
  }
});

test('diffPrompts keeps unchanged lines and marks the changed words within an edited line', () => {
  const before = 'Line one.\n\nThe headline should be short.\n\nLine three.';
  const after = 'Line one.\n\nThe headline should name the subject.\n\nLine three.';
  const blocks = diffPrompts(before, after);
  assert.equal(blocks.filter((b) => b.type === 'change').length, 1);
  const change = blocks.find((b) => b.type === 'change');
  assert.deepEqual(change.removed, ['The headline should be short.']);
  assert.deepEqual(change.added, ['The headline should name the subject.']);
  assert.equal(change.words.filter((r) => r.type === 'same').map((r) => r.text).join(''), 'The headline should ');
  assert.deepEqual(countChangedWords(blocks), { added: 3, removed: 2 });
});

test('diffPrompts reports added and removed lines on their own', () => {
  const blocks = diffPrompts('a\nb\nc', 'a\nc\nd');
  const changes = blocks.filter((b) => b.type === 'change');
  assert.deepEqual(changes.map((c) => [c.removed, c.added]), [[['b'], []], [[], ['d']]]);
});

test('diffWords rebuilds both texts from its runs', () => {
  const before = 'the quick brown fox jumps';
  const after = 'the slow brown dog jumps high';
  const runs = diffWords(before, after);
  assert.equal(runs.filter((r) => r.type !== 'add').map((r) => r.text).join(''), before);
  assert.equal(runs.filter((r) => r.type !== 'del').map((r) => r.text).join(''), after);
});

test('diffPrompts shows a mostly rewritten stretch as old lines then new ones', () => {
  const blocks = diffPrompts('Keep.\nWrite a short headline.\nKeep too.', 'Keep.\nName the subject, then hook the reader hard.\nKeep too.');
  const change = blocks.find((b) => b.type === 'change');
  assert.equal(change.words, null);
  assert.deepEqual(change.removed, ['Write a short headline.']);
  assert.deepEqual(change.added, ['Name the subject, then hook the reader hard.']);
});
