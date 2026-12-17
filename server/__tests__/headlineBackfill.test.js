import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PgDialect } from 'drizzle-orm/pg-core';
import { backfillHeadlines, restoreRefusedHeadlines, rerollHeadline, APPROVED_HEADLINES } from '../data/headline-backfill.js';

// New headlines for older listed articles (server/data/headline-backfill.js), with the database faked.
const dialect = new PgDialect();
const APPROVED_ID = Object.keys(APPROVED_HEADLINES)[0];
const article = (id, headline) => ({ id, claimText: `claim ${id}`, articleData: { headline, sections: [] } });

/** A fake db: the first article select returns `rows`, later ones none; updates succeed. */
function fakeDb(rows, saved = []) {
  const updates = [];
  const selects = [];
  const marked = [];
  const restored = [];
  return {
    updates,
    selects,
    marked,
    restored,
    execute: async (query) => {
      const { sql, params } = dialect.sqlToQuery(query);
      const text = sql.trim();
      if (text.startsWith('SELECT') && text.includes('original_headline')) return { rows: saved };
      if (text.startsWith('SELECT')) {
        selects.push({ sql, params });
        return { rows: selects.length === 1 ? rows : [] };
      }
      if (text.includes('headline_refused') && text.includes('jsonb_build_object')) {
        restored.push(params[0]);
        return { rows: [{ id: params[0] }] };
      }
      if (params.length === 2) {
        marked.push({ id: params[1], set: JSON.parse(params[0]) });
        return { rows: [] };
      }
      updates.push({ id: params.at(-2), oldHeadline: params.at(-1), set: JSON.parse(params[0]) });
      return { rows: [{ id: params.at(-2) }] };
    },
  };
}

test('listed public articles get a new headline, keeping the old one; editor-approved ones are used as they are', async () => {
  process.env.XAI_API_KEY ||= 'test-key';
  const db = fakeDb([article('a1', 'Old One'), article(APPROVED_ID, 'Old Two'), article('a3', 'Old Three'), article('a4', 'Old Four')]);
  const asked = [];
  const counts = await backfillHeadlines({
    db,
    write: async (articleData, claim) => {
      asked.push(claim);
      if (claim === 'claim a3') throw new Error('timed out');
      if (claim === 'claim a4') return null; // refused
      return 'A New Headline';
    },
  });

  assert.deepEqual(counts, { done: 2, refused: 1, failed: 1 });
  assert.deepEqual(asked.sort(), ['claim a1', 'claim a3', 'claim a4'], 'no call for the approved one');
  assert.deepEqual(db.marked, [{ id: 'a4', set: { headline_version: 1, headline_refused: true } }], 'a refused one keeps its headline and is not asked again');
  const byId = Object.fromEntries(db.updates.map((u) => [u.id, u]));
  assert.deepEqual(byId.a1.set, { headline: 'A New Headline', original_headline: 'Old One', headline_version: 1 });
  assert.equal(byId.a1.oldHeadline, 'Old One', 'only replaces the headline it read');
  assert.equal(byId[APPROVED_ID].set.headline, APPROVED_HEADLINES[APPROVED_ID]);
  assert.equal(byId.a3, undefined, 'a failed one is left for the next start');
  assert.match(db.selects[0].sql, /is_public AND listing_status = 'listed'/);
});

test('a refusal saved as a headline is replaced by the old headline', async () => {
  const db = fakeDb([], [
    { id: 'r1', headline: "I can't write a headline that sells a false cancer claim as if the evidence proved it." },
    { id: 'ok', headline: 'The Tiny Mites in Your Mattress May Be Killing You' },
  ]);
  assert.equal(await restoreRefusedHeadlines(db), 1);
  assert.deepEqual(db.restored, ['r1']);
});

test('an admin reroll writes a new headline and keeps the first one as original_headline', async () => {
  const saved = [];
  const db = { execute: async (query) => saved.push(dialect.sqlToQuery(query)) };
  const articleData = { headline: 'Second Try', original_headline: 'First Ever', headline_version: 1, headline_refused: true };
  const headline = await rerollHeadline({ articleId: 'x1', claimText: 'c', articleData, db, write: async () => 'Third Try' });
  assert.equal(headline, 'Third Try');
  assert.deepEqual(JSON.parse(saved[0].params[0]), { headline: 'Third Try', original_headline: 'First Ever', headline_version: 1 });
  assert.match(saved[0].sql, /- 'headline_refused'/);

  const none = await rerollHeadline({ articleId: 'x1', claimText: 'c', articleData, db, write: async () => null });
  assert.equal(none, null);
  assert.equal(saved.length, 1, 'nothing saved when the model writes none');
});
