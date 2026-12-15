/** The site's editor (pipeline/curation): its verdict read from the model's answer. LLM faked. */
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';

let answer;
const calls = [];
const realGrok = await import('../../lib/grok.js');
mock.module(import.meta.resolve('../../lib/grok.js'), {
  namedExports: {
    ...realGrok,
    callGrokJson: async (messages, options) => {
      calls.push({ messages, options });
      return { parsed: answer, rawContent: JSON.stringify(answer) };
    },
  },
});
const { judgeClaim } = await import('../curation/index.js');

test('a verdict and its reason', async () => {
  answer = { listed: false, reason: 'About the person typing it (rule 1).' };
  assert.deepEqual(await judgeClaim('I am the best'), { listed: false, reason: 'About the person typing it (rule 1).' });
  assert.equal(calls.at(-1).messages[1].content, 'Claim: I am the best');
  assert.match(calls.at(-1).messages[0].content, /HIDE a claim when/);
  assert.equal(calls.at(-1).options.temperature, 0);
});

test('a reason in an odd shape still comes back as text', async () => {
  answer = { listed: true, reason: ['Specific', 'and arguable.'] };
  assert.deepEqual(await judgeClaim('kangaroos cannot jump'), { listed: true, reason: 'Specific\n\nand arguable.' });
});

test('an answer with no verdict is an error, not a guess', async () => {
  answer = { reason: 'hmm' };
  await assert.rejects(judgeClaim('x'), /no listed\/hidden verdict/);
});
