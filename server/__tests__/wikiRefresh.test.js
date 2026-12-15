import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { diffPage, canonical } from '../wiki-refresh/pageSpans.js';
import { createWikimediaClient } from '../wiki-refresh/wikimedia.js';

const page = { title: 'Example', pageId: 7 };
const row = (id, section, text, kind, unit, span, extra = {}) => ({
  id: String(id), title: 'Example', page_id: '7', section, kind, unit_index: unit, span_index: span, span_text: text, citations: [{ url: 'https://a.example', title: 'A' }], ...extra,
});
const span = (section, text, kind, unitIndex, spanIndex, citations = [{ title: 'A', url: 'https://a.example' }]) => ({ section, text, kind, unitIndex, spanIndex, citations });

describe('diffPage', () => {
  test('an unchanged article changes nothing (citation key order aside)', () => {
    const rows = [row(1, 'Intro', 'One.', 'paragraph', 0, 0), row(2, 'Intro', 'Two.', 'paragraph', 0, 1)];
    const spans = [span('Intro', 'One.', 'paragraph', 0, 0), span('Intro', 'Two.', 'paragraph', 0, 1)];
    assert.deepEqual(diffPage(rows, spans, page), { updates: [], inserts: [], removes: [], kept: 2 });
  });

  test('changed text is inserted and the old row removed; unchanged rows keep their ids, moving if they shifted', () => {
    const rows = [row(1, 'Intro', 'One.', 'paragraph', 0, 0), row(2, 'History', 'Two.', 'paragraph', 1, 0), row(3, 'History', 'Three.', 'paragraph', 2, 0)];
    const spans = [
      span('Intro', 'One, edited.', 'paragraph', 0, 0),
      span('History', 'New paragraph.', 'paragraph', 1, 0),
      span('History', 'Two.', 'paragraph', 2, 0),
      span('History', 'Three.', 'paragraph', 3, 0),
    ];
    const diff = diffPage(rows, spans, page);
    assert.deepEqual(diff.inserts.map((s) => s.text), ['One, edited.', 'New paragraph.']);
    assert.deepEqual(diff.removes, [1]);
    assert.deepEqual(diff.updates.map((u) => [u.id, u.span.unitIndex, u.moved]), [[2, 2, true], [3, 3, true]]);
    assert.equal(diff.kept, 2);
  });

  test('the same text twice matches two rows, preferring the one already in place', () => {
    const rows = [row(1, 'S', 'Same.', 'list_item', 0, 0), row(2, 'S', 'Same.', 'list_item', 1, 0)];
    const diff = diffPage(rows, [span('S', 'Same.', 'list_item', 1, 0)], page);
    assert.deepEqual(diff.updates, []);
    assert.deepEqual(diff.removes, [1]);
  });

  test('a renamed article keeps its rows (and their vectors), only retitled', () => {
    const rows = [row(1, 'Intro', 'One.', 'paragraph', 0, 0, { title: 'Old name' })];
    const diff = diffPage(rows, [span('Intro', 'One.', 'paragraph', 0, 0)], page);
    assert.deepEqual(diff.inserts, []);
    assert.deepEqual(diff.updates.map((u) => [u.id, u.moved]), [[1, true]]);
  });

  test('changed citations update the row in place', () => {
    const rows = [row(1, 'Intro', 'One.', 'paragraph', 0, 0)];
    const diff = diffPage(rows, [span('Intro', 'One.', 'paragraph', 0, 0, [{ url: 'https://b.example' }])], page);
    assert.deepEqual(diff.updates.map((u) => [u.id, u.moved]), [[1, false]]);
  });

  test('rows another page left under this title are adopted or removed', () => {
    const rows = [row(1, 'Intro', 'One.', 'paragraph', 0, 0, { page_id: '99' }), row(2, 'Intro', 'Gone.', 'paragraph', 0, 1, { page_id: '99' })];
    const diff = diffPage(rows, [span('Intro', 'One.', 'paragraph', 0, 0)], page);
    assert.deepEqual(diff.updates.map((u) => [u.id, u.moved]), [[1, false]]);
    assert.deepEqual(diff.removes, [2]);
  });

  test('canonical JSON ignores key order', () => {
    assert.equal(canonical({ b: 1, a: [{ d: 2, c: null }] }), canonical({ a: [{ c: null, d: 2 }], b: 1 }));
    assert.notEqual(canonical({ a: 1 }), canonical({ a: 2 }));
  });
});

describe('Wikimedia client', () => {
  const response = (status, body, headers = {}) => ({ status, headers: new Headers(headers), text: async () => body });

  test('identifies itself, spaces requests out and runs at most `concurrency` at once', async () => {
    const starts = [];
    let running = 0;
    let most = 0;
    const fetch = async (url, { headers }) => {
      assert.equal(headers['User-Agent'], 'test-agent/1.0 (https://example.com/)');
      starts.push(Date.now());
      most = Math.max(most, ++running);
      await new Promise((resolve) => setTimeout(resolve, 30));
      running--;
      return response(200, '{"query":{}}');
    };
    const wiki = createWikimediaClient({ userAgent: 'test-agent/1.0 (https://example.com/)', perMinute: 3000, concurrency: 2, fetch, log: () => {} });
    await Promise.all(Array.from({ length: 6 }, () => wiki.api({ action: 'query' })));
    assert.equal(most, 2);
    for (let i = 1; i < starts.length; i++) assert.ok(starts[i] - starts[i - 1] >= 15, `gap ${starts[i] - starts[i - 1]} ms`);
    assert.equal(wiki.stats.requests, 6);
  });

  test('waiting requests go out by priority', async () => {
    const order = [];
    const fetch = async (url) => {
      order.push(new URL(url).searchParams.get('n'));
      return response(200, '{}');
    };
    const wiki = createWikimediaClient({ userAgent: 'x', perMinute: 6000, concurrency: 1, fetch, log: () => {} });
    await Promise.all([
      wiki.api({ n: 'first' }, { priority: 2 }), // starts at once: nothing else is waiting yet
      wiki.api({ n: 'low' }, { priority: 2 }),
      wiki.api({ n: 'high' }, { priority: 0 }),
      wiki.api({ n: 'middle' }, { priority: 1 }),
    ]);
    assert.deepEqual(order, ['first', 'high', 'middle', 'low']);
  });

  test('a 429 or maxlag waits for Retry-After and retries; a missing revision is null', async () => {
    let calls = 0;
    const slept = [];
    const fetch = async (url) => {
      calls++;
      if (url.includes('rest.php')) return response(404, 'not found');
      if (calls === 1) return response(429, 'slow down', { 'retry-after': '1' });
      if (calls === 2) return response(200, '{"error":{"code":"maxlag","info":"lagged"}}', { 'retry-after': '1' });
      return response(200, '{"query":{"ok":true}}');
    };
    const wiki = createWikimediaClient({ userAgent: 'x', perMinute: 6000, fetch, log: () => {}, sleep: async (ms) => slept.push(ms) });
    const json = await wiki.api({ action: 'query' });
    assert.deepEqual(json, { query: { ok: true } });
    assert.equal(wiki.stats.throttled, 2);
    assert.equal(await wiki.html(5), null);
  });

  test('an API error is thrown, not retried', async () => {
    let calls = 0;
    const fetch = async () => {
      calls++;
      return response(200, '{"error":{"code":"badvalue","info":"nope"}}');
    };
    const wiki = createWikimediaClient({ userAgent: 'x', perMinute: 6000, fetch, log: () => {} });
    await assert.rejects(wiki.api({ action: 'query' }), /badvalue/);
    assert.equal(calls, 1);
  });
});
