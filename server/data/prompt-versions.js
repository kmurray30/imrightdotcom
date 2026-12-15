/**
 * The history of the live pipeline's system prompts (schema.js's promptVersions): which prompt
 * each LLM stage used, and since when. The Workshop uses it to show which version an article was
 * made with next to the latest one.
 */

import { sql } from 'drizzle-orm';
import { getDb, schema } from '../db/index.js';
import { hashPrompt, systemPromptOf, PROMPT_STAGES } from '../../pipeline/workshop/prompts.js';

// Articles read per backfill query. Each reads a few fields of a large debug blob, so this keeps
// every query far inside the pool's statement timeout.
const BACKFILL_BATCH = 25;

/**
 * Records prompts the live pipeline uses, keeping the first time each was seen. Called at startup
 * with the prompt files, so the latest version is in the history before any article uses it.
 *
 * @param {{ [stage: number]: string }} promptsByStage
 */
export async function recordPromptVersions(promptsByStage) {
  const db = getDb();
  if (!db) return;
  const rows = PROMPT_STAGES.filter((stage) => promptsByStage[stage]).map((stage) => ({
    stage,
    promptHash: hashPrompt(promptsByStage[stage]),
    systemPrompt: promptsByStage[stage],
  }));
  if (rows.length === 0) return;
  await db.insert(schema.promptVersions).values(rows).onConflictDoNothing();
}

/**
 * Adds the prompts older articles were made with (from each article's stored raw LLM input) to the
 * history, with the time of the earliest article that used each. Runs in the background after
 * startup, a small batch at a time, and records its progress, so a restart resumes where it left
 * off and it does nothing once finished.
 */
export async function backfillPromptVersions() {
  const db = getDb();
  if (!db) return;
  await db.insert(schema.promptVersionsBackfill).values({ id: 1 }).onConflictDoNothing();
  const [state] = await db.select().from(schema.promptVersionsBackfill).where(sql`id = 1`);
  if (state.done) return;

  let lastArticleId = state.lastArticleId;
  let added = 0;
  for (;;) {
    const { rows } = await db.execute(sql`
      SELECT article_id, created_at,
             debug_data->'conspiratorRawInput'->'anglesMessages'->0 AS "1",
             debug_data->'tabloidRawInput'->'messages'->0 AS "5",
             debug_data->'counterarguerRawInput'->'sections'->0->'messages'->0 AS "7"
      FROM pipeline_debug
      WHERE ${lastArticleId ? sql`article_id > ${lastArticleId}` : sql`true`}
      ORDER BY article_id
      LIMIT ${BACKFILL_BATCH}
    `);
    if (rows.length === 0) break;

    const versions = new Map();
    for (const row of rows) {
      for (const stage of PROMPT_STAGES) {
        const prompt = systemPromptOf(row[stage]);
        if (!prompt) continue;
        const promptHash = hashPrompt(prompt);
        const key = `${stage}:${promptHash}`;
        const seenAt = new Date(row.created_at);
        const existing = versions.get(key);
        if (!existing || seenAt < existing.firstSeenAt) {
          versions.set(key, { stage, promptHash, systemPrompt: prompt, firstSeenAt: seenAt });
        }
      }
    }
    if (versions.size > 0) {
      await db
        .insert(schema.promptVersions)
        .values([...versions.values()])
        .onConflictDoUpdate({
          target: [schema.promptVersions.stage, schema.promptVersions.promptHash],
          set: { firstSeenAt: sql`least(${schema.promptVersions.firstSeenAt}, excluded.first_seen_at)` },
        });
      added += versions.size;
    }
    lastArticleId = rows[rows.length - 1].article_id;
    await db.update(schema.promptVersionsBackfill).set({ lastArticleId }).where(sql`id = 1`);
  }
  await db.update(schema.promptVersionsBackfill).set({ done: true }).where(sql`id = 1`);
  console.log(`[prompt-versions] backfill finished (${added} prompt uses recorded)`);
}

/**
 * Version number (1 = oldest) and first-seen time for each given prompt, by stage. A prompt that
 * isn't in the history (an edited Workshop prompt, or no database) maps to null.
 *
 * @param {{ [stage: number]: string|null }} promptsByStage
 * @returns {Promise<{ [stage: number]: { version: number, firstSeenAt: Date } | null }>}
 */
export async function lookupPromptVersions(promptsByStage) {
  const result = Object.fromEntries(PROMPT_STAGES.map((stage) => [stage, null]));
  const db = getDb();
  if (!db) return result;
  const { rows } = await db.execute(sql`
    SELECT stage, prompt_hash, first_seen_at,
           row_number() OVER (PARTITION BY stage ORDER BY first_seen_at, id) AS version
    FROM prompt_versions
  `);
  for (const stage of PROMPT_STAGES) {
    const text = promptsByStage[stage];
    if (!text) continue;
    const hash = hashPrompt(text);
    const row = rows.find((r) => Number(r.stage) === stage && r.prompt_hash === hash);
    if (row) {
      result[stage] = { version: Number(row.version), firstSeenAt: row.first_seen_at };
    }
  }
  return result;
}
