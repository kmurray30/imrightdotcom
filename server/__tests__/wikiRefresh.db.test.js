/**
 * The refresher end to end against a real Postgres (with pgvector), a fake
 * Wikipedia and fake embeddings: seeds three articles and a small index,
 * runs the refresher until its queue and backfill are done, then checks
 * the rows, the delta log and the in-RAM index.
 * Runs only with REFRESH_TEST_DATABASE_URL set to a throwaway database: it
 * drops and recreates the span and refresher tables there.
 */
import { describe, test, before, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const url = process.env.REFRESH_TEST_DATABASE_URL;
const DIMS = 256;

/** A deterministic unit vector per text. */
function fakeVector(text) {
  let seed = 2166136261;
  for (const char of text) seed = Math.imul(seed ^ char.charCodeAt(0), 16777619) >>> 0;
  const out = new Float32Array(DIMS);
  let norm = 0;
  for (let i = 0; i < DIMS; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    out[i] = seed / 2 ** 32 - 0.5;
    norm += out[i] ** 2;
  }
  for (let i = 0; i < DIMS; i++) out[i] /= Math.sqrt(norm);
  return out;
}

describe('wiki refresher against Postgres', { skip: !url && 'set REFRESH_TEST_DATABASE_URL to a throwaway database to run' }, () => {
  const fixture = fs.readFileSync(new URL('../../tools/wiki-index/__tests__/fixtures/parsoid-sample.html', import.meta.url), 'utf8');
  const edited = fixture
    .replace('is a lead paragraph with a single citation', 'is a lead paragraph, edited today, with a single citation')
    .replace(
      '<p>Stacked citations',
      '<p>A brand new paragraph reports something that happened this week.<sup class="mw-ref reference" id="cite_ref-3-9" typeof="mw:Extension/ref" data-mw=\'{"name":"ref","body":{"id":"mw-reference-text-cite_note-3"}}\'><a href="./Test_Article#cite_note-3"><span class="mw-reflink-text">[3]</span></a></sup></p>\n<p>Stacked citations'
    );
  const twoHoursAgo = new Date(Date.now() - 2 * 3_600_000).toISOString().replace(/\.\d+Z$/, 'Z');
  const logs = [];
  let pool;
  let refresher;
  let spanIndex;
  let extractSpans;
  const seeded = {}; // title → ids

  const wiki = {
    stats: { requests: 0, throttled: 0, failed: 0 },
    async api(params) {
      if (params.list === 'recentchanges') {
        return {
          query: {
            recentchanges: [
              { type: 'edit', ns: 0, title: 'Test Article', pageid: 1, revid: 101, rcid: 10, timestamp: twoHoursAgo },
              { type: 'edit', ns: 2, title: 'User:Someone', pageid: 50, revid: 5001, rcid: 11, timestamp: twoHoursAgo },
              { type: 'new', ns: 0, title: 'Fourth', pageid: 4, revid: 401, rcid: 12, timestamp: twoHoursAgo },
              { type: 'log', ns: 0, title: 'Third', pageid: 0, revid: 0, rcid: 13, timestamp: twoHoursAgo, logtype: 'delete', logaction: 'delete' },
            ].filter((rc) => rc.timestamp >= params.rcstart),
          },
        };
      }
      if (params.list === 'logevents') {
        const events = params.letype === 'create'
          ? [{ logpage: 6, pageid: 6, title: 'Sixth', timestamp: '2026-10-05T00:00:00Z', params: {} }]
          : [{ logpage: 1, pageid: 1, title: 'Draft:Test Article', timestamp: '2026-10-06T00:00:00Z', params: { target_ns: 0, target_title: 'Test Article' } },
            { logpage: 7, pageid: 7, title: 'Other', timestamp: '2026-10-07T00:00:00Z', params: { target_ns: 2, target_title: 'User:Other' } }];
        return { query: { logevents: events } };
      }
      if (params.prop === 'info') {
        const pages = {
          1: { pageid: 1, ns: 0, title: 'Test Article', lastrevid: 101 },
          2: { pageid: 2, ns: 0, title: 'Second', lastrevid: 200 },
          3: { pageid: 3, missing: true },
          4: { pageid: 4, ns: 0, title: 'Fourth', lastrevid: 401 },
          6: { pageid: 6, ns: 0, title: 'Sixth', lastrevid: 601, redirect: true },
        };
        return { query: { pages: params.pageids.split('|').map((id) => pages[id] ?? { pageid: Number(id), missing: true }) } };
      }
      throw new Error(`unexpected request ${JSON.stringify(params)}`);
    },
    async html(revision) {
      if (revision === 101) return edited;
      if (revision === 401) return fixture.replaceAll('Test Article', 'Fourth');
      throw new Error(`unexpected revision ${revision}`);
    },
  };

  before(async () => {
    process.env.DATABASE_URL = url;
    mock.module(new URL('../../pipeline/stages/wiki_searcher/arcticEmbeddings.js', import.meta.url).href, {
      namedExports: { ARCTIC_DIMS: DIMS, embedPassages: async (texts) => texts.map(fakeVector), embedQueries: async (texts) => texts.map(fakeVector), warmUp: async () => {} },
    });
    const { getPool } = await import('../db/pool.js');
    pool = getPool();
    for (const table of ['wiki_citation_spans', 'wiki_citation_spans_unembedded', 'wiki_span_index_meta', 'wiki_span_index_lists', 'wiki_span_index_delta', 'wiki_refresh_queue', 'wiki_refresh_pages', 'wiki_refresh_state']) {
      await pool.query(`DROP TABLE IF EXISTS ${table}`);
    }
    const { ensureSpansTable } = await import('../../tools/wiki-index/embeddingIndex.js');
    await ensureSpansTable();
    ({ extractSpans } = await import('../../tools/wiki-index/spanExtractor.js'));
    const options = { includeListItems: true, includeTableRows: true };

    // Three indexed articles at the snapshot's revisions.
    const vectors = [];
    for (const [pageId, title, revision] of [[1, 'Test Article', 100], [2, 'Second', 200], [3, 'Third', 300]]) {
      const { spans, unembedded } = extractSpans({ name: title, article_body: { html: fixture } }, options);
      const { rows } = await pool.query(
        `INSERT INTO wiki_citation_spans (title, page_id, version_identifier, section, kind, unit_index, span_index, span_text, citations, embedding)
         SELECT $1, $2, $3, t.section, t.kind, t.u, t.s, t.text, t.citations, t.embedding::halfvec(${DIMS})
         FROM unnest($4::text[], $5::text[], $6::int[], $7::int[], $8::text[], $9::jsonb[], $10::text[]) AS t(section, kind, u, s, text, citations, embedding)
         RETURNING id, span_text, embedding::text AS embedding`,
        [
          title, pageId, revision,
          spans.map((s) => s.section), spans.map((s) => s.kind), spans.map((s) => s.unitIndex), spans.map((s) => s.spanIndex), spans.map((s) => s.text),
          spans.map((s) => JSON.stringify(s.citations)),
          spans.map((s) => `[${Array.from(fakeVector(`${title} — ${s.section}: ${s.text}`)).join(',')}]`),
        ]
      );
      seeded[title] = rows.map((row) => Number(row.id));
      for (const row of rows) vectors.push({ id: Number(row.id), vector: Float32Array.from(JSON.parse(row.embedding)) });
      for (const s of unembedded) {
        await pool.query(
          `INSERT INTO wiki_citation_spans_unembedded (title, page_id, version_identifier, section, kind, unit_index, span_index, span_text, citations, reason)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
          [title, pageId, revision, s.section, s.kind, s.unitIndex, s.spanIndex, s.text, JSON.stringify(s.citations), s.reason]
        );
      }
    }

    // A small index over them, built the way build-span-index.js builds it (codebooks trained with filler vectors).
    const pq = await import('../../pipeline/stages/wiki_searcher/pq.js');
    spanIndex = await import('../../pipeline/stages/wiki_searcher/spanIndex.js');
    const lists = 4;
    const m = 32;
    const training = 3000;
    const sample = new Float32Array(training * DIMS);
    for (let i = 0; i < training; i++) sample.set(i < vectors.length ? vectors[i].vector : fakeVector(`filler ${i}`), i * DIMS);
    const centroids = pq.kmeans(sample, training, DIMS, 0, DIMS, lists, { iterations: 5, seed: 1 });
    const norms = spanIndex.listNorms(centroids, lists, DIMS);
    const residuals = new Float32Array(training * DIMS);
    for (let i = 0; i < training; i++) {
      const list = spanIndex.nearestList(centroids, norms, lists, DIMS, sample, i * DIMS);
      for (let d = 0; d < DIMS; d++) residuals[i * DIMS + d] = sample[i * DIMS + d] - centroids[list * DIMS + d];
    }
    const codebooks = pq.trainPq(residuals, training, DIMS, m, { iterations: 4 });
    const shell = spanIndex.makeIndex({ lists, dims: DIMS, m, centroids, codebooks, listOffsets: new Uint32Array(lists + 1), ids: new Uint32Array(0), codes: new Uint8Array(0) });
    const byList = Array.from({ length: lists }, () => ({ ids: [], codes: [] }));
    for (const { id, vector } of vectors) {
      const { list, codes } = spanIndex.encodeSpan(shell, vector);
      byList[list].ids.push(id);
      byList[list].codes.push(...codes);
    }
    for (const sql of spanIndex.INDEX_TABLES_SQL) await pool.query(sql);
    const bytes = (typed) => Buffer.from(typed.buffer, typed.byteOffset, typed.byteLength);
    await pool.query(
      `INSERT INTO wiki_span_index_meta (version, status, spans, lists, dims, m, centroids, codebooks, list_sizes) VALUES (1, 'complete', $1, $2, $3, $4, $5, $6, $7)`,
      [vectors.length, lists, DIMS, m, bytes(centroids), bytes(codebooks), bytes(Uint32Array.from(byList, (l) => l.ids.length))]
    );
    for (let l = 0; l < lists; l++) {
      await pool.query('INSERT INTO wiki_span_index_lists (version, list_id, ids, codes) VALUES (1, $1, $2, $3)', [l, bytes(Uint32Array.from(byList[l].ids)), Buffer.from(byList[l].codes)]);
    }

    refresher = await import('../wiki-refresh/refresher.js');
    refresher.startWikiRefresh({ client: wiki, idleMs: 200, log: (text) => logs.push(text) });
    const deadline = Date.now() + 60_000;
    for (;;) {
      const { rows: [state] } = await pool.query(
        `SELECT (SELECT count(*) FROM wiki_refresh_queue)::int AS queued,
                (SELECT value->>'step' FROM wiki_refresh_state WHERE name = 'backfill') AS backfill`
      ).catch(() => ({ rows: [{}] }));
      if (state.queued === 0 && state.backfill === 'done') break;
      if (Date.now() > deadline) throw new Error(`refresher did not finish: ${JSON.stringify(state)}\n${logs.join('\n')}`);
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    await refresher.stopWikiRefresh();
  });

  after(async () => {
    await refresher?.stopWikiRefresh();
    await pool?.end();
  });

  const rowsOf = async (pageId) =>
    (await pool.query('SELECT id, title, version_identifier, section, kind, unit_index, span_index, span_text FROM wiki_citation_spans WHERE page_id = $1 ORDER BY kind, unit_index, span_index', [pageId])).rows;

  test('an edited article keeps its unchanged rows and embeds only the new text', async () => {
    const rows = await rowsOf(1);
    const before = new Set(seeded['Test Article']);
    const added = rows.filter((row) => !before.has(Number(row.id)));
    assert.deepEqual(added.map((row) => row.span_text).sort(), [
      'A brand new paragraph reports something that happened this week.',
      'Test Article is a lead paragraph, edited today, with a single citation at the end of the first sentence.',
    ]);
    assert.ok(added.every((row) => row.version_identifier === '101'));
    assert.equal(rows.length, seeded['Test Article'].length + 1, 'one sentence replaced, one paragraph added');
    const history = rows.filter((row) => row.section === 'History' && row.kind === 'paragraph');
    assert.ok(history.some((row) => row.span_text.startsWith('Stacked citations') && row.unit_index === 2), 'the paragraph after the new one moved down');
    const { rows: [page] } = await pool.query('SELECT revision FROM wiki_refresh_pages WHERE page_id = 1');
    assert.equal(page.revision, '101');
  });

  test('a deleted article is removed, a new one added, an unchanged one left alone', async () => {
    assert.equal((await rowsOf(3)).length, 0);
    const { rows: [{ n }] } = await pool.query("SELECT count(*)::int AS n FROM wiki_citation_spans_unembedded WHERE page_id = 3");
    assert.equal(n, 0);
    const fourth = await rowsOf(4);
    assert.equal(fourth.length, seeded.Second.length);
    assert.ok(fourth.every((row) => row.title === 'Fourth' && row.version_identifier === '401'));
    assert.deepEqual((await rowsOf(2)).map((row) => Number(row.id)).sort((a, b) => a - b), [...seeded.Second].sort((a, b) => a - b));
    assert.equal((await rowsOf(6)).length, 0, 'a redirect has no rows');
  });

  test('the in-RAM index and a fresh load of index + delta log agree', async () => {
    const live = spanIndex.getSpanIndex();
    const reloaded = await spanIndex.loadSpanIndex({ log: () => {} });
    const { rows: added } = await pool.query("SELECT id, embedding::text AS embedding FROM wiki_citation_spans WHERE version_identifier IN (101, 401)");
    const { rows: [{ adds, removes }] } = await pool.query(
      'SELECT count(*) FILTER (WHERE list_id IS NOT NULL)::int AS adds, count(*) FILTER (WHERE list_id IS NULL)::int AS removes FROM wiki_span_index_delta'
    );
    assert.equal(adds, added.length);
    assert.equal(removes, 1 + seeded.Third.length, 'the replaced sentence and the deleted article');
    for (const index of [live, reloaded]) {
      assert.equal(index.delta.added, added.length);
      assert.equal(index.delta.removedCount, removes);
      for (const row of added) {
        const vector = Float32Array.from(JSON.parse(row.embedding));
        const [best] = spanIndex.searchIndex(index, vector, { probes: index.lists, candidates: 5 });
        assert.equal(best.id, Number(row.id));
      }
      const everything = spanIndex.searchIndex(index, fakeVector('anything'), { probes: index.lists, candidates: 1000 }).map((hit) => hit.id);
      for (const id of seeded.Third) assert.ok(!everything.includes(id));
    }
  });

  test('progress is saved: queue empty, cursor moved, backfill done', async () => {
    const { rows } = await pool.query('SELECT name, value FROM wiki_refresh_state ORDER BY name');
    const state = Object.fromEntries(rows.map((row) => [row.name, row.value]));
    assert.equal(state.recentchanges.start, twoHoursAgo);
    assert.equal(state.recentchanges.lastRcid, 13);
    assert.equal(state.backfill.step, 'done');
    assert.equal(state.backfill.checked, 3);
    assert.ok(logs.some((line) => line.startsWith('running')), logs.join('\n'));
  });
});
