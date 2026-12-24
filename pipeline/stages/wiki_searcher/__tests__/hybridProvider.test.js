import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLinkStore, encodePage, encodeShard, findPage, pageKey, shardOf, shardPath } from '../linkStore.js';
import { fetchWiki, spansInParagraph } from '../providers/hybrid.js';
import { pagesFromRows } from '../../../../tools/wiki-index/scripts/build-link-store.js';

const cite = (url) => [{ url, type: 'web', title: 'T', archive_url: null, extra: 'dropped' }];
const OWL = {
  key: '1', title: 'Owl', revision: 10,
  spans: [
    { section: 'Vision', text: 'Owls can rotate their heads as much as 270 degrees.', citations: cite('https://a.example') },
    { section: 'Vision', text: 'Their eyes are very large for the size of the skull.', citations: cite('https://b.example') },
    { section: 'Vision', text: 'This one is only backed by a printed book, no link.', citations: [{ title: 'Book' }] },
  ],
};

function memoryBucket(files = new Map()) {
  return { files, get: async (path) => files.get(path) ?? null, put: async (path, body) => void files.set(path, body) };
}
async function storeWith(...pages) {
  const bucket = memoryBucket();
  const shards = new Map();
  for (const page of pages) {
    const shard = shardOf(page.key);
    shards.set(shard, [...(shards.get(shard) ?? []), encodePage(page)]);
  }
  for (const [shard, lines] of shards) await bucket.put(shardPath(shard), await encodeShard(lines));
  return { bucket, links: createLinkStore(bucket) };
}
const paragraph = (fields) => ({ page_id: 1, title: 'Owl', section: 'Vision', revision_id: 10, score: 1, text: OWL.spans.map((s) => s.text).join(' '), ...fields });
const run = (options) => fetchWiki({ topic: 'owls', search_queries: ['owl eyes large'], angles: [] }, options);

test('a stored page comes back with its linked spans, also from between other pages in its file', async () => {
  const lines = [encodePage({ ...OWL, key: '11' }), encodePage(OWL), encodePage({ ...OWL, key: 't:"Quoted" [x]' })];
  const text = lines.join('\n');
  assert.equal(findPage(text, '1').key, '1');
  assert.equal(findPage(text, '11').key, '11');
  assert.equal(findPage(text, 't:"Quoted" [x]').spans.length, 2);
  assert.equal(findPage(text, '2'), null);
  const { links } = await storeWith(OWL);
  const page = await links.getPage(1, 'Owl');
  assert.deepEqual(page.spans.map((s) => s.citations[0].url), ['https://a.example', 'https://b.example']);
  assert.equal(await links.getPage(2, 'Eagle'), null);
});

test('a page stored without its id is found by title, and a saved newer copy wins', async () => {
  const { links } = await storeWith({ ...OWL, key: pageKey(null, 'Owl') });
  assert.equal((await links.getPage(1, 'Owl')).revision, 10);
  await links.savePage({ pageId: 1, title: 'Owl', revision: 12, spans: OWL.spans.slice(0, 1) });
  const page = await links.getPage(1, 'Owl');
  assert.deepEqual([page.revision, page.spans.length], [12, 1]);
});

test('only the footnotes inside the paragraph count, the ones about the term first', () => {
  const text = 'Owls can rotate their heads as much as 270 degrees.[3] Their eyes are very large, for the size of the skull.';
  const spans = spansInParagraph(paragraph({ text }), OWL, 'owl eyes large');
  assert.deepEqual(spans.map((s) => s.citations[0].url), ['https://b.example', 'https://a.example']);
  assert.deepEqual(spansInParagraph(paragraph({ text: 'Something else entirely about owls.' }), OWL, 'owl'), []);
});

test('Wikipedia is asked only when links are short and the stored page is older than the one searched', async () => {
  const { links, bucket } = await storeWith(OWL);
  const asked = [];
  const fetchPage = async (p) => (asked.push(p.revision_id), { pageId: 1, title: 'Owl', revision: p.revision_id, spans: [{ section: 'Diet', text: 'Owls mostly eat small mammals and insects.', citations: cite('https://c.example') }] });
  await run({ links, fetchPage, search: async () => [paragraph({ text: 'An uncited paragraph about owls.' })] });
  assert.deepEqual(asked, []);
  const newer = paragraph({ revision_id: 20, text: 'Owls mostly eat small mammals and insects.' });
  const result = await run({ links, fetchPage, search: async () => [newer] });
  assert.deepEqual(asked, [20]);
  assert.equal(result.span_matches['owl eyes large'][0].citations[0].url, 'https://c.example');
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.ok(bucket.files.has('live/v1/1.zst'));
  await run({ links, fetchPage, search: async () => [newer] });
  assert.deepEqual(asked, [20]);
});

test('one failed search leaves the rest; all failing, or no link store, fails the run', async () => {
  const { links } = await storeWith(OWL);
  const data = { topic: 'owls', search_queries: ['a', 'b'], angles: [] };
  const search = async (term) => { if (term === 'a') throw new Error('down'); return [paragraph()]; };
  const result = await fetchWiki(data, { links, search });
  assert.deepEqual([result.span_matches.a.length, result.span_matches.b.length], [0, 2]);
  await assert.rejects(fetchWiki(data, { links, search: async () => { throw new Error('down'); } }), /down/);
  await assert.rejects(fetchWiki(data, { links: { getPage: async () => { throw new Error('no store'); } }, search }), /no store/);
});

test('copied rows become pages, in page order, with the newest revision', () => {
  const row = (...fields) => Buffer.concat(fields.flatMap((f) => {
    const length = Buffer.alloc(4);
    length.writeInt32BE(f === null ? -1 : Buffer.byteLength(String(f)));
    return [length, Buffer.from(String(f ?? ''))];
  }));
  const pages = pagesFromRows(Buffer.concat([
    row(7, 'Ünï', 5, 1, 0, 'S', 'second', '[{"url":"u"}]'),
    row(7, 'Ünï', 9, 0, 1, 'S', 'first', '[]'),
    row(null, 'No id', 1, 0, 0, '', 'x', '[]'),
  ]));
  assert.deepEqual([...pages.keys()], ['7', 't:No id']);
  assert.deepEqual([pages.get('7').revision, pages.get('7').title, pages.get('7').spans.map((s) => s.text)], [9, 'Ünï', ['first', 'second']]);
});
