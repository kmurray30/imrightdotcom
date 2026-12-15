/**
 * The history of the live pipeline's system prompts (schema.js's promptVersions): which prompt
 * each LLM stage used, and since when. The Workshop uses it to show which version an article was
 * made with next to the latest one.
 */

import { sql } from 'drizzle-orm';
import { getDb, schema } from '../db/index.js';
import { hashPrompt, PROMPT_STAGES } from '../../pipeline/workshop/prompts.js';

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
