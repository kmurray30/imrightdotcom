/** Model routing (lib/llm-providers.js) and the fallback chain in lib/grok.js. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveModel } from '../llm-providers.js';
import { callGrok, callGrokJson, getTokenUsage, resetTokenUsage, looksLikeRefusal } from '../grok.js';

function jsonReply(content, usage = { prompt_tokens: 10, completion_tokens: 4 }) {
  return new Response(JSON.stringify({ choices: [{ message: { content } }], usage }), { status: 200 });
}

test('a model id names its provider; a bare id is xAI', () => {
  assert.equal(resolveModel('grok-4.7').providerId, 'xai');
  const deepinfra = resolveModel('deepinfra:deepseek-ai/DeepSeek-V4.1-Flash-1214');
  assert.equal(deepinfra.providerId, 'deepinfra');
  assert.equal(deepinfra.apiModel, 'deepseek-ai/DeepSeek-V4.1-Flash-1214');
  assert.throws(() => resolveModel('nope:model'));
});

test('each provider gets its own URL, model name and extras', async (t) => {
  const realFetch = globalThis.fetch;
  t.after(() => (globalThis.fetch = realFetch));
  const sent = [];
  globalThis.fetch = async (url, init) => {
    sent.push({ url, body: JSON.parse(init.body) });
    return jsonReply('ok');
  };
  await callGrok([{ role: 'user', content: 'x' }], { apiKey: 'k', model: 'deepinfra:zai-org/GLM-5.3-Flash', reasoning_effort: 'low', fallbackModels: false });
  await callGrok([{ role: 'user', content: 'x' }], { apiKey: 'k', model: 'venice:some-model', fallbackModels: false });
  assert.match(sent[0].url, /deepinfra/);
  assert.equal(sent[0].body.model, 'zai-org/GLM-5.3-Flash');
  assert.equal(sent[0].body.reasoning_effort, 'none', 'thinking stays off, whatever the caller asks');
  assert.match(sent[1].url, /venice/);
  assert.equal(sent[1].body.venice_parameters.include_venice_system_prompt, false);
});

test('a refusal or a failure falls back to the next model', async (t) => {
  const realFetch = globalThis.fetch;
  t.after(() => (globalThis.fetch = realFetch));
  const models = [];
  globalThis.fetch = async (url, init) => {
    const { model } = JSON.parse(init.body);
    models.push(model);
    if (model === 'first') return jsonReply("I'm sorry, but I can't help with that.");
    if (model === 'second') return new Response('policy', { status: 400 });
    return jsonReply('{"headline": "Fine"}');
  };
  const { parsed } = await callGrokJson([{ role: 'user', content: 'x' }], {
    apiKey: 'k',
    model: 'first',
    fallbackModels: ['second', 'third'],
    maxTransportRetries: 0,
  });
  assert.deepEqual(parsed, { headline: 'Fine' });
  assert.deepEqual(models, ['first', 'second', 'third']);
});

test("reasoning counted inside completion_tokens isn't counted twice", async (t) => {
  const realFetch = globalThis.fetch;
  t.after(() => (globalThis.fetch = realFetch));
  globalThis.fetch = async () =>
    jsonReply('ok', { prompt_tokens: 10, completion_tokens: 60, completion_tokens_details: { reasoning_tokens: 55 } });
  resetTokenUsage();
  await callGrok([{ role: 'user', content: 'x' }], { apiKey: 'k', model: 'deepinfra:x', fallbackModels: false });
  assert.equal(getTokenUsage().outputTokens, 60);
  resetTokenUsage();
  await callGrok([{ role: 'user', content: 'x' }], { apiKey: 'k', model: 'grok-4.7', fallbackModels: false });
  assert.equal(getTokenUsage().outputTokens, 115);
});

test('a cost the provider reports is used as it is', async (t) => {
  const realFetch = globalThis.fetch;
  t.after(() => (globalThis.fetch = realFetch));
  globalThis.fetch = async () => jsonReply('ok', { prompt_tokens: 10, completion_tokens: 60, estimated_cost: 0.123 });
  resetTokenUsage();
  await callGrok([{ role: 'user', content: 'x' }], { apiKey: 'k', model: 'deepinfra:x', fallbackModels: false });
  assert.equal(getTokenUsage().costUsd, 0.123);
});

test('refusal text is recognised', () => {
  assert.ok(looksLikeRefusal("I'm sorry, but I can't write that."));
  assert.ok(!looksLikeRefusal('{"headline": "I Was Right All Along"}'));
});
