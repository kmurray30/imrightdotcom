/**
 * DB access for Workshop workbenches — one module per concern, same pattern
 * as articles.js/feedback.js. A workbench runs one stage at a time
 * (startStageRun's conditional update is what enforces that).
 */

import { eq, desc, sql } from 'drizzle-orm';
import { getDb, schema } from '../db/index.js';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function createRun({ createdByUserId, sourceArticleId, claimText, startStage = null, stageConfig = {}, stageState = {} }) {
  const db = getDb();
  const [row] = await db
    .insert(schema.workshopRuns)
    .values({ createdByUserId, sourceArticleId: sourceArticleId ?? null, claimText, startStage, stageConfig, stageState })
    .returning();
  return row;
}

/**
 * Marks one stage as running, unless any stage of this workbench already is. Returns the row, or
 * null when another stage is running.
 */
export async function startStageRun(id, stageKey) {
  const db = getDb();
  const state = schema.workshopRuns.stageState;
  const [row] = await db
    .update(schema.workshopRuns)
    .set({
      status: 'running',
      errorMessage: null,
      stageState: sql`${state} || jsonb_build_object('stages', coalesce(${state}->'stages', '{}'::jsonb) ||
        jsonb_build_object(${stageKey}::text, coalesce(${state}->'stages'->${stageKey}::text, '{}'::jsonb) ||
          jsonb_build_object('status', 'running', 'error', null, 'startedAt', now())))`,
      updatedAt: new Date(),
    })
    .where(sql`${schema.workshopRuns.id} = ${id} AND ${schema.workshopRuns.status} <> 'running'`)
    .returning();
  return row ?? null;
}

/** Stores a finished stage: its debug-data fields merged into resultData, and its new stage state. */
export async function finishStageRun(id, { resultData, stageState }) {
  const db = getDb();
  await db
    .update(schema.workshopRuns)
    .set({ status: 'done', errorMessage: null, resultData, stageState, updatedAt: new Date() })
    .where(eq(schema.workshopRuns.id, id));
}

/** Records what of this workbench was last published to its source article. */
export async function markPublished(id, published) {
  const db = getDb();
  const state = schema.workshopRuns.stageState;
  await db
    .update(schema.workshopRuns)
    .set({ stageState: sql`jsonb_set(${state}, '{published}', ${JSON.stringify(published)}::jsonb)`, updatedAt: new Date() })
    .where(eq(schema.workshopRuns.id, id));
}

/** Marks a running stage as failed; its earlier output, if any, stays. */
export async function failStageRun(id, stageKey, errorMessage) {
  const db = getDb();
  const state = schema.workshopRuns.stageState;
  await db
    .update(schema.workshopRuns)
    .set({
      status: 'error',
      errorMessage,
      stageState: sql`jsonb_set(${state}, ARRAY['stages', ${stageKey}::text],
        coalesce(${state}->'stages'->${stageKey}::text, '{}'::jsonb) || jsonb_build_object('status', 'error', 'error', ${errorMessage}::text))`,
      updatedAt: new Date(),
    })
    .where(eq(schema.workshopRuns.id, id));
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
 * Marks stages left running by a previous server process as failed: a restart or deploy ends
 * them, and nothing else would. Call at startup. (During a deploy the old process may still finish
 * a stage; finishStageRun then records it.)
 */
export async function failInterruptedRuns() {
  const db = getDb();
  if (!db) return;
  const message = 'Interrupted by a server restart. Run it again.';
  const state = schema.workshopRuns.stageState;
  await db
    .update(schema.workshopRuns)
    .set({
      status: 'error',
      errorMessage: message,
      // Every stage still marked running (at most one) becomes an error.
      stageState: sql`CASE WHEN ${state} ? 'stages' THEN jsonb_set(${state}, '{stages}', (
        SELECT coalesce(jsonb_object_agg(key, CASE WHEN value->>'status' = 'running'
          THEN value || jsonb_build_object('status', 'error', 'error', ${message}::text) ELSE value END), '{}'::jsonb)
        FROM jsonb_each(${state}->'stages'))) ELSE ${state} END`,
      updatedAt: new Date(),
    })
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
