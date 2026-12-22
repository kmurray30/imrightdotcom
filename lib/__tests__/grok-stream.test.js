/** callGrok with onText: reads the streamed response, reporting the text as it arrives. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { callGrok, getTokenUsage, resetTokenUsage } from '../grok.js';

function sseResponse(lines) {
  const encoder = new TextEncoder();
  const body = new ReadableStream({
    start(controller) {
      // Split mid-line on purpose: chunks don't line up with events.
      const text = lines.map((line) => `data: ${line}\n\n`).join('');
      for (let i = 0; i < text.length; i += 7) controller.enqueue(encoder.encode(text.slice(i, i + 7)));
      controller.close();
    },
  });
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

test('streams the response text and still returns it whole, with usage', async (t) => {
  const realFetch = globalThis.fetch;
  t.after(() => (globalThis.fetch = realFetch));
  let sentBody;
  globalThis.fetch = async (url, init) => {
    sentBody = JSON.parse(init.body);
    return sseResponse([
      JSON.stringify({ choices: [{ delta: { role: 'assistant' } }] }),
      JSON.stringify({ choices: [{ delta: { content: '{"a": ' } }] }),
      JSON.stringify({ choices: [{ delta: { content: '"hi"}' }, finish_reason: 'stop' }] }),
      JSON.stringify({ choices: [], usage: { prompt_tokens: 12, completion_tokens: 5 } }),
      '[DONE]',
    ]);
  };
  resetTokenUsage();
  const seen = [];
  const content = await callGrok([{ role: 'user', content: 'x' }], { apiKey: 'test', onText: (text) => seen.push(text) });
  assert.equal(content, '{"a": "hi"}');
  assert.deepEqual(seen, ['{"a": ', '{"a": "hi"}']);
  assert.equal(sentBody.stream, true);
  const { inputTokens, outputTokens, costUsd } = getTokenUsage();
  assert.deepEqual({ inputTokens, outputTokens }, { inputTokens: 12, outputTokens: 5 });
  assert.ok(costUsd > 0);
});

test('without onText the request is not streamed', async (t) => {
  const realFetch = globalThis.fetch;
  t.after(() => (globalThis.fetch = realFetch));
  let sentBody;
  globalThis.fetch = async (url, init) => {
    sentBody = JSON.parse(init.body);
    return Response.json({ choices: [{ message: { content: 'plain' } }] });
  };
  assert.equal(await callGrok([{ role: 'user', content: 'x' }], { apiKey: 'test' }), 'plain');
  assert.equal(sentBody.stream, false);
});
