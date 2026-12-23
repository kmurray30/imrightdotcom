/** The article's writer (stage 5) as a stream: the plan first, then finished pieces, and a break-off. */
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { finishedPieces, generateArticle } from '../stages/tabloid_generator/index.js';

const PLAN = { theory: 'Cats lay eggs.', facts: ['a'], sections: ['one', 'two', 'three'], photo_query: 'cat' };
const section = (n) => ({ heading: `Reason ${n}`, paragraphs: [{ text: `Proof [${n}](1).` }] });
const ARTICLE = { intro: 'You have a cat.', sections: [section(1), section(2), section(3)], conclusion: 'So there.' };
const FULL = JSON.stringify({ plan: PLAN, article: ARTICLE });
const SOURCES = { cats: [{ link: 'https://example.com/a', title: 'Cats', content: 'Cats exist.' }] };

/** A streamed answer; `broken` ends the connection with an error instead of finishing. */
function stream(text, { broken = false } = {}) {
  const encoder = new TextEncoder();
  const chunks = text.match(/[\s\S]{1,30}/g).map((content) => `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`);
  let i = 0;
  const body = new ReadableStream({
    pull(controller) {
      if (i < chunks.length) controller.enqueue(encoder.encode(chunks[i++]));
      else if (broken) controller.error(new TypeError('terminated'));
      else controller.close();
    },
  });
  return new Response(body, { status: 200 });
}

async function write(t, replies) {
  const requests = [];
  const key = process.env.DEEPINFRA_API_KEY;
  process.env.DEEPINFRA_API_KEY = 'test';
  mock.method(globalThis, 'fetch', async (url, init) => {
    requests.push(JSON.parse(init.body));
    return replies.shift()();
  });
  t.after(() => {
    mock.restoreAll();
    if (key === undefined) delete process.env.DEEPINFRA_API_KEY;
    else process.env.DEEPINFRA_API_KEY = key;
  });
  const plans = [];
  const drafts = [];
  const result = await generateArticle('cats lay eggs', SOURCES, null, {
    model: 'deepinfra:deepseek-ai/DeepSeek-V4.1-Flash-1214',
    onPlan: (plan) => plans.push(plan),
    onDraft: ({ article }) => drafts.push(structuredClone(article)),
  });
  return { result, plans, drafts, requests };
}

test('only whole pieces count as finished', () => {
  const upTo = (marker) => FULL.slice(0, FULL.indexOf(marker) + marker.length);
  assert.equal(finishedPieces(upTo('"facts"')).plan, null);
  assert.deepEqual(finishedPieces(upTo('"intro":"You have')), { plan: PLAN, article: { sections: [] } });
  assert.deepEqual(finishedPieces(upTo('Reason 2')).article, { intro: ARTICLE.intro, sections: [section(1)] });
  assert.deepEqual(finishedPieces(upTo('"conclusion":"So')).article, { intro: ARTICLE.intro, sections: ARTICLE.sections });
});

test('the plan comes once, then each piece as it is finished', async (t) => {
  const { result, plans, drafts } = await write(t, [() => stream(FULL)]);
  assert.deepEqual(plans, [PLAN]);
  assert.deepEqual(drafts.map((d) => d.sections.length), [0, 1, 2, 3]);
  assert.deepEqual(result.article, { ...ARTICLE, photo_query: 'cat' });
});

for (const [how, broken] of [['drops', true], ['stops short', false]]) {
  test(`an answer that ${how} half-way is carried on, not started again`, async (t) => {
    const cut = FULL.slice(0, FULL.indexOf('Reason 3'));
    const { result, plans, requests } = await write(t, [
      () => stream(cut, { broken }),
      () => Response.json({ choices: [{ message: { content: JSON.stringify({ sections: [section(3)], conclusion: 'So there.' }) } }] }),
    ]);
    assert.equal(plans.length, 1);
    assert.equal(requests.length, 2);
    assert.deepEqual(JSON.parse(requests[1].messages.at(-2).content).article.sections, [section(1), section(2)]);
    assert.deepEqual(result.article, { ...ARTICLE, photo_query: 'cat' });
  });
}

test('an answer that breaks before the plan is in starts again', async (t) => {
  const { result, plans, requests } = await write(t, [() => stream(FULL.slice(0, 40), { broken: true }), () => stream(FULL)]);
  assert.equal(requests.length, 2);
  assert.deepEqual(plans, [PLAN]);
  assert.equal(result.article.sections.length, 3);
});
