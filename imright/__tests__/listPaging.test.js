import { describe, test } from 'node:test';
import assert from 'node:assert';
import { toPage } from '../scripts/articles.js';

describe('toPage (History / Profile / Bookmarks paging)', () => {
  const rows = (n) => Array.from({ length: n }, (_, i) => ({ id: `a${i}` }));

  test('an extra row means there is a next page', () => {
    const page = toPage(rows(31), 0, 30);
    assert.strictEqual(page.items.length, 30);
    assert.strictEqual(page.items.at(-1).id, 'a29');
    assert.strictEqual(page.nextCursor, 30);
  });

  test('exactly a full page is the last page', () => {
    assert.deepStrictEqual(toPage(rows(30), 0, 30), { items: rows(30), nextCursor: null });
  });

  test('a short page is the last page', () => {
    assert.deepStrictEqual(toPage(rows(5), 30, 30), { items: rows(5), nextCursor: null });
  });

  test('the next cursor counts from the current one', () => {
    assert.strictEqual(toPage(rows(31), 60, 30).nextCursor, 90);
  });

  test('no rows', () => {
    assert.deepStrictEqual(toPage([], 0, 30), { items: [], nextCursor: null });
  });
});
