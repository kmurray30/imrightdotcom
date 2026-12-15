/**
 * Brings one article's rows in wiki_citation_spans (and _unembedded) up to
 * a newly extracted revision, changing as little as possible:
 * - a stored span whose section and text are unchanged keeps its row: its
 *   id (which the in-RAM index files it under) and its vector, so it is
 *   not embedded again. Only its locator, title or citations are updated,
 *   and only when they changed;
 * - new text is embedded and inserted; text that is gone is deleted;
 * - the index is told about both (spanIndex.js writeDelta/applyDelta).
 * The title is left out of the match, so a renamed article keeps its
 * vectors (embedded under the old title, which barely moves them).
 */
import { SPANS_TABLE } from '../../pipeline/stages/wiki_searcher/spansTable.js';
import { encodeSpan, writeDelta } from '../../pipeline/stages/wiki_searcher/spanIndex.js';

export const UNEMBEDDED_TABLE = 'wiki_citation_spans_unembedded';
const DIMS = 256;

/** JSON with object keys sorted, so two equal values (one read back from JSONB) compare equal. */
export function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

/**
 * Which stored rows to keep (and update), which spans to insert and which
 * rows to delete. A row matches a span with the same section and text; a
 * row already at the span's place is preferred, so an unchanged article
 * changes nothing.
 * @param {Array<{id, title, page_id, section, kind, unit_index, span_index, span_text, citations}>} rows
 * @param {Array<{section, kind, unitIndex, spanIndex, text, citations}>} spans
 * @returns {{ updates: Array<{ id: number, span: object, moved: boolean }>, inserts: object[], removes: number[], kept: number }}
 */
export function diffPage(rows, spans, { title, pageId }) {
  const textKey = (section, text) => `${section}\u0000${text}`;
  const placeKey = (key, kind, unit, index) => `${key}\u0000${kind}\u0000${unit}\u0000${index}`;
  const atPlace = new Map();
  const byText = new Map();
  for (const row of rows) {
    const key = textKey(row.section, row.span_text);
    atPlace.set(placeKey(key, row.kind, row.unit_index, row.span_index), row);
    if (!byText.has(key)) byText.set(key, []);
    byText.get(key).push(row);
  }
  const used = new Set();
  const matched = spans.map((span) => {
    const row = atPlace.get(placeKey(textKey(span.section, span.text), span.kind, span.unitIndex, span.spanIndex));
    if (!row || used.has(row)) return null;
    used.add(row);
    return row;
  });
  spans.forEach((span, i) => {
    if (matched[i]) return;
    const row = (byText.get(textKey(span.section, span.text)) ?? []).find((candidate) => !used.has(candidate));
    if (!row) return;
    used.add(row);
    matched[i] = row;
  });

  const updates = [];
  const inserts = [];
  spans.forEach((span, i) => {
    const row = matched[i];
    if (!row) {
      inserts.push(span);
      return;
    }
    const moved = row.title !== title || row.kind !== span.kind || row.unit_index !== span.unitIndex || row.span_index !== span.spanIndex;
    if (moved || Number(row.page_id) !== pageId || canonical(row.citations) !== canonical(span.citations)) {
      updates.push({ id: Number(row.id), span, moved });
    }
  });
  const removes = rows.filter((row) => !used.has(row)).map((row) => Number(row.id));
  return { updates, inserts, removes, kept: spans.length - inserts.length };
}

/** The article's stored rows: those of its page_id (under any title) and any left under its title by another page. */
export async function readPageRows(client, { pageId, title }) {
  const [spans, unembedded] = await Promise.all([
    client.query(
      `SELECT id, title, page_id, section, kind, unit_index, span_index, span_text, citations FROM ${SPANS_TABLE}
       WHERE page_id = $1 OR title = $2`,
      [pageId, title]
    ),
    client.query(
      `SELECT title, page_id, section, kind, unit_index, span_index, span_text, citations, reason FROM ${UNEMBEDDED_TABLE}
       WHERE page_id = $1 OR title = $2`,
      [pageId, title]
    ),
  ]);
  return { rows: spans.rows, unembeddedRows: unembedded.rows };
}

function unembeddedKey(rows, toValues) {
  return rows.map(toValues).map(canonical).sort().join('\n');
}

/** True when the stored unembedded rows already say what the extraction says. */
function sameUnembedded(storedRows, spans, { title, pageId }) {
  const stored = unembeddedKey(storedRows, (r) => [r.title, Number(r.page_id), r.section, r.kind, r.unit_index, r.span_index, r.span_text, r.citations, r.reason]);
  const extracted = unembeddedKey(spans, (s) => [title, pageId, s.section, s.kind, s.unitIndex, s.spanIndex, s.text, s.citations, s.reason]);
  return stored === extracted;
}

/**
 * Writes one article in the caller's open transaction. `vectors` holds one
 * unit vector per diff.inserts entry. Returns the index change to apply
 * once the transaction commits: { added: [{ id, list, codes }], removed: ids, seq }.
 */
export async function writePage(client, index, { pageId, title, revision }, { unembeddedRows }, diff, vectors, unembedded) {
  const { updates, inserts, removes } = diff;
  if (removes.length > 0) await client.query(`DELETE FROM ${SPANS_TABLE} WHERE id = ANY($1::bigint[])`, [removes]);

  // Moved rows go to unused places first (negative unit_index), so no row lands on one another still holds.
  const moved = updates.filter((u) => u.moved).map((u) => u.id);
  if (moved.length > 0) {
    await client.query(
      `UPDATE ${SPANS_TABLE} s SET unit_index = -t.n FROM unnest($1::bigint[]) WITH ORDINALITY AS t(id, n) WHERE s.id = t.id`,
      [moved]
    );
  }
  if (updates.length > 0) {
    await client.query(
      `UPDATE ${SPANS_TABLE} s SET title = $1, page_id = $2, kind = t.kind, unit_index = t.unit_index, span_index = t.span_index,
         citations = t.citations, updated_at = now()
       FROM unnest($3::bigint[], $4::text[], $5::int[], $6::int[], $7::jsonb[]) AS t(id, kind, unit_index, span_index, citations)
       WHERE s.id = t.id`,
      [
        title, pageId,
        updates.map((u) => u.id),
        updates.map((u) => u.span.kind),
        updates.map((u) => u.span.unitIndex),
        updates.map((u) => u.span.spanIndex),
        updates.map((u) => JSON.stringify(u.span.citations)),
      ]
    );
  }

  const added = [];
  if (inserts.length > 0) {
    const { rows: insertedRows } = await client.query(
      `INSERT INTO ${SPANS_TABLE} (title, page_id, version_identifier, section, kind, unit_index, span_index, span_text, citations, embedding)
       SELECT $1, $2, $3, t.section, t.kind, t.unit_index, t.span_index, t.span_text, t.citations, t.embedding::halfvec(${DIMS})
       FROM unnest($4::text[], $5::text[], $6::int[], $7::int[], $8::text[], $9::jsonb[], $10::text[])
         AS t(section, kind, unit_index, span_index, span_text, citations, embedding)
       RETURNING id, kind, unit_index, span_index`,
      [
        title, pageId, revision,
        inserts.map((s) => s.section),
        inserts.map((s) => s.kind),
        inserts.map((s) => s.unitIndex),
        inserts.map((s) => s.spanIndex),
        inserts.map((s) => s.text),
        inserts.map((s) => JSON.stringify(s.citations)),
        vectors.map((v) => `[${Array.from(v).join(',')}]`),
      ]
    );
    const place = (kind, unit, span) => `${kind}\u0000${unit}\u0000${span}`;
    const idAt = new Map(insertedRows.map((r) => [place(r.kind, r.unit_index, r.span_index), Number(r.id)]));
    inserts.forEach((span, i) => {
      const id = idAt.get(place(span.kind, span.unitIndex, span.spanIndex));
      added.push({ id, ...encodeSpan(index, vectors[i]) });
    });
  }

  if (!sameUnembedded(unembeddedRows, unembedded, { title, pageId })) {
    await client.query(`DELETE FROM ${UNEMBEDDED_TABLE} WHERE page_id = $1 OR title = $2`, [pageId, title]);
    if (unembedded.length > 0) {
      await client.query(
        `INSERT INTO ${UNEMBEDDED_TABLE} (title, page_id, version_identifier, section, kind, unit_index, span_index, span_text, citations, reason)
         SELECT $1, $2, $3, t.* FROM unnest($4::text[], $5::text[], $6::int[], $7::int[], $8::text[], $9::jsonb[], $10::text[])
           AS t(section, kind, unit_index, span_index, span_text, citations, reason)`,
        [
          title, pageId, revision,
          unembedded.map((s) => s.section),
          unembedded.map((s) => s.kind),
          unembedded.map((s) => s.unitIndex),
          unembedded.map((s) => s.spanIndex),
          unembedded.map((s) => s.text),
          unembedded.map((s) => JSON.stringify(s.citations)),
          unembedded.map((s) => s.reason),
        ]
      );
    }
  }

  const change = { added, removed: removes };
  change.seq = await writeDelta(client, index, change);
  return change;
}

/** Deletes every row of a page that is gone (deleted, now a redirect, or moved out of articles), in the caller's transaction. */
export async function removePage(client, index, pageId) {
  const { rows } = await client.query(`DELETE FROM ${SPANS_TABLE} WHERE page_id = $1 RETURNING id`, [pageId]);
  await client.query(`DELETE FROM ${UNEMBEDDED_TABLE} WHERE page_id = $1`, [pageId]);
  const change = { added: [], removed: rows.map((row) => Number(row.id)) };
  change.seq = await writeDelta(client, index, change);
  return change;
}
