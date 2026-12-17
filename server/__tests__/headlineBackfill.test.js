import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PgDialect } from 'drizzle-orm/pg-core';
import { backfillHeadlines, APPROVED_HEADLINES } from '../data/headline-backfill.js';

// New headlines for older listed articles (server/data/headline-backfill.js), with the database faked.
const dialect = new PgDialect();
const APPROVED_ID = Object.keys(APPROVED_HEADLINES)[0];
const article = (id, headline) => ({ id, claimText: `claim ${id}`, articleData: { headline, sections: [] } });

/** A fake db: the first select returns `rows`, later selects none; updates succeed. */
function fakeDb(rows) {
  const updates = [];
  const selects = [];
  return {
    updates,
    selects,
    execute: async (query) => {
      const { sql, params } = dialect.sqlToQuery(query);
      if (sql.trim().startsWith('SELECT')) {
        selects.push({ sql, params });
        return { rows: selects.length === 1 ? rows : [] };
      }
      updates.push({ id: params.at(-2), oldHeadline: params.at(-1), set: JSON.parse(params[0]) });
      return { rows: [{ id: params.at(-2) }] };
    },
  };
}

test('listed public articles get a new headline, keeping the old one; editor-approved ones are used as they are', async () => {
  process.env.XAI_API_KEY ||= 'test-key';
  const db = fakeDb([article('a1', 'Old One'), article(APPROVED_ID, 'Old Two'), article('a3', 'Old Three')]);
  const asked = [];
  const counts = await backfillHeadlines({
    db,
    write: async (articleData, claim) => {
      asked.push(claim);
      if (claim === 'claim a3') throw new Error('timed out');
      return 'A New Headline';
    },
  });

  assert.deepEqual(counts, { done: 2, failed: 1 });
  assert.deepEqual(asked.sort(), ['claim a1', 'claim a3'], 'no call for the approved one');
  const byId = Object.fromEntries(db.updates.map((u) => [u.id, u]));
  assert.deepEqual(byId.a1.set, { headline: 'A New Headline', original_headline: 'Old One', headline_version: 1 });
  assert.equal(byId.a1.oldHeadline, 'Old One', 'only replaces the headline it read');
  assert.equal(byId[APPROVED_ID].set.headline, APPROVED_HEADLINES[APPROVED_ID]);
  assert.equal(byId.a3, undefined, 'a failed one is left for the next start');
  assert.match(db.selects[0].sql, /is_public AND listing_status = 'listed'/);
});
