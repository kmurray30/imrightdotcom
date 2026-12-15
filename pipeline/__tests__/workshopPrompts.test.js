import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import { systemPromptsFromDebugData, hashPrompt, currentSystemPrompts } from '../workshop/prompts.js';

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

test('hashPrompt is sha256 hex of the UTF-8 text', () => {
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
