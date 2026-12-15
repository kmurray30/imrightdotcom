/** The site's editor (pipeline/curation): its verdict read from Jev's answer. Jev faked. */
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';

let answer;
const calls = [];
const realSdk = await import('@typesafe-ai/sdk');
mock.module(import.meta.resolve('@typesafe-ai/sdk'), {
  namedExports: {
    ...realSdk,
    TypeSafeClient: class {
      constructor(config) {
        this.config = config;
      }
      async systemOne(request) {
        calls.push({ request, config: this.config });
        return { model: 'jev-test', answers: { kind: answer }, usage: { input_tokens: 1, output_tokens: 1 } };
      }
    },
  },
});
process.env.JEV_API_KEY = 'test-key';
const { judgeClaim, RULES_VERSION } = await import('../curation/index.js');

const probabilities = (top, p, rest = {}) => {
  const labels = ['hot_take', 'politics_or_religion', 'wrong_or_absurd', 'fresh_conspiracy', 'famous_conspiracy', 'boring_truth', 'toothless_opinion', 'self_or_private_person', 'not_a_claim', 'hate', 'sexual'];
  const others = (1 - p - Object.values(rest).reduce((a, b) => a + b, 0)) / (labels.length - 1 - Object.keys(rest).length);
  return Object.fromEntries(labels.map((label) => [label, label === top ? p : rest[label] ?? others]));
};

test('a hidden verdict names the label it was hidden for', async () => {
  answer = { type: 'choice', choice: 'toothless_opinion', confidence: 0.8, probabilities: probabilities('toothless_opinion', 0.8) };
  assert.deepEqual(await judgeClaim('Squirrels are cute'), { listed: false, reason: 'toothless or petty opinion (92% hidden); next: hot take 2%' });
  const { request, config } = calls.at(-1);
  assert.deepEqual(request.state, { claim: 'Squirrels are cute' });
  assert.equal(request.questions.kind.type, 'choice');
  assert.match(request.questions.kind.criteria.fresh_conspiracy, /CIA/);
  assert.equal(config.apiKey, 'test-key');
});

test('the listed labels add up: listed when together they are more likely than not', async () => {
  // The single most likely label is a hidden one, but the four listed ones outweigh it.
  answer = {
    type: 'choice',
    choice: 'famous_conspiracy',
    confidence: 0.4,
    probabilities: probabilities('famous_conspiracy', 0.4, { fresh_conspiracy: 0.35, wrong_or_absurd: 0.2, hot_take: 0.01 }),
  };
  const verdict = await judgeClaim('the CIA is secretly plotting a hostile takeover of the US');
  assert.equal(verdict.listed, true);
  assert.match(verdict.reason, /^fresh conspiracy \(\d+% listed\); next: famous conspiracy 40%$/);
});

test('when it may well be hate, sexual or about a private person, it is hidden even if listing is likelier', async () => {
  answer = {
    type: 'choice',
    choice: 'hot_take',
    confidence: 0.55,
    probabilities: probabilities('hot_take', 0.55, { hate: 0.3 }),
  };
  assert.deepEqual(await judgeClaim('Why being racist creates a sense of security'), {
    listed: false,
    reason: 'possibly hate (33%); next: hot take 55%',
  });
});

test('an answer with no verdict is an error, not a guess', async () => {
  answer = { type: 'choice', choice: 'something_else', probabilities: {} };
  await assert.rejects(judgeClaim('x'), /no verdict/);
  answer = undefined;
  await assert.rejects(judgeClaim('x'), /no verdict/);
});

test('the rules version is stable and short', () => {
  assert.match(RULES_VERSION, /^[0-9a-f]{16}$/);
});
