/**
 * DB access for Workshop experiments — one module per concern, same pattern
 * as articles.js/feedback.js.
 */

import { eq, desc, sql } from 'drizzle-orm';
import { getDb, schema } from '../db/index.js';
import { PROMPT_STAGES, systemPromptOf } from '../../pipeline/workshop/prompts.js';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function createRun({ createdByUserId, sourceArticleId, claimText, startStage, stageConfig }) {
  const db = getDb();
  const [row] = await db
    .insert(schema.workshopRuns)
    .values({ createdByUserId, sourceArticleId: sourceArticleId ?? null, claimText, startStage, stageConfig })
    .returning();
  return row;
}

export async function getRun(id) {
  if (!UUID_PATTERN.test(id)) return null;
  const db = getDb();
  const [row] = await db.select().from(schema.workshopRuns).where(eq(schema.workshopRuns.id, id)).limit(1);
  return row ?? null;
}

export async function listRuns({ cursor = 0, limit = 50 } = {}) {
  const db = getDb();
  return db
    .select({
      id: schema.workshopRuns.id,
      createdByUserId: schema.workshopRuns.createdByUserId,
      sourceArticleId: schema.workshopRuns.sourceArticleId,
      claimText: schema.workshopRuns.claimText,
      startStage: schema.workshopRuns.startStage,
      status: schema.workshopRuns.status,
      errorMessage: schema.workshopRuns.errorMessage,
      createdAt: schema.workshopRuns.createdAt,
    })
    .from(schema.workshopRuns)
    .orderBy(desc(schema.workshopRuns.createdAt))
    .limit(limit)
    .offset(cursor);
}

export async function completeRun(id, resultData) {
  const db = getDb();
  await db
    .update(schema.workshopRuns)
    .set({ status: 'done', resultData, updatedAt: new Date() })
    .where(eq(schema.workshopRuns.id, id));
}

export async function failRun(id, errorMessage) {
  const db = getDb();
  await db
    .update(schema.workshopRuns)
    .set({ status: 'error', errorMessage, updatedAt: new Date() })
    .where(eq(schema.workshopRuns.id, id));
}

/** Debug-style rendering reads just this column — kept separate from getRun
 * so the (potentially large) result_data blob isn't fetched by routes that
 * only need run status (e.g. polling). */
export async function getDebugDataForRun(id) {
  if (!UUID_PATTERN.test(id)) return null;
  const db = getDb();
  const [row] = await db
    .select({ resultData: schema.workshopRuns.resultData })
    .from(schema.workshopRuns)
    .where(eq(schema.workshopRuns.id, id))
    .limit(1);
  return row?.resultData ?? null;
}

/**
 * Marks runs left "running" by a previous server process as failed: a restart or deploy ends them,
 * and nothing else would. Call at startup. (During a deploy the old process may still finish a
 * run; completeRun then sets it to done.)
 */
export async function failInterruptedRuns() {
  const db = getDb();
  if (!db) return;
  await db
    .update(schema.workshopRuns)
    .set({ status: 'error', errorMessage: 'Interrupted by a server restart. Start it again.', updatedAt: new Date() })
    .where(eq(schema.workshopRuns.status, 'running'));
}

export async function getKnownModels(provider) {
  const db = getDb();
  const rows = await db
    .select({ modelName: schema.workshopKnownModels.modelName })
    .from(schema.workshopKnownModels)
    .where(eq(schema.workshopKnownModels.provider, provider));
  return rows.map((r) => r.modelName);
}

export async function rememberKnownModel(provider, modelName) {
  const db = getDb();
  await db.insert(schema.workshopKnownModels).values({ provider, modelName }).onConflictDoNothing();
}

/**
 * The system prompts an article was made with, read from just the first message of each LLM
 * stage's raw input (the same fields as systemPromptsFromDebugData, without loading the whole
 * debug blob). Null when the article has no debug data.
 */
export async function getSystemPromptsForArticle(articleId) {
  if (!UUID_PATTERN.test(articleId)) return null;
  const db = getDb();
  const debug = schema.pipelineDebug.debugData;
  const [row] = await db
    .select({
      1: sql`${debug}->'conspiratorRawInput'->'anglesMessages'->0`,
      5: sql`${debug}->'tabloidRawInput'->'messages'->0`,
      7: sql`${debug}->'counterarguerRawInput'->'sections'->0->'messages'->0`,
    })
    .from(schema.pipelineDebug)
    .where(eq(schema.pipelineDebug.articleId, articleId))
    .limit(1);
  if (!row) return null;
  return Object.fromEntries(PROMPT_STAGES.map((stage) => [stage, systemPromptOf(row[stage])]));
}
