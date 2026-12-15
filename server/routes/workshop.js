/**
 * Admin-only Workshop API: resume the pipeline from an existing article at
 * Conspirator/Tabloid Generator/Counterarguer with a different provider,
 * model, or system prompt, to compare against the original. Mounted at
 * /api/workshop in server/index.js. Every route behind requireAdmin — see
 * that module's docstring for why a non-admin gets 404, not 403.
 */

import { Router } from 'express';
import { requireAdmin } from '../auth/require-admin.js';
import { HttpError } from '../http-error.js';
import { buildHtml as buildDebugHtml } from '../../pipeline/debug-view/index.js';
import * as Workshop from '../data/workshop.js';
import * as Articles from '../data/articles.js';
import { listProviders, getProviderAdapter } from '../../pipeline/workshop/providers/index.js';
import { runWorkshopPipeline } from '../../pipeline/workshop/run-workshop.js';
import { stageOutputs } from '../../pipeline/workshop/outputs.js';
import { runWithInteractionContext } from '../../lib/interaction-context.js';
import { currentSystemPrompts, systemPromptsFromDebugData, PROMPT_STAGES } from '../../pipeline/workshop/prompts.js';
import { lookupPromptVersions } from '../data/prompt-versions.js';

const START_STAGES = PROMPT_STAGES;

// Read once: prompt changes ship with a deploy, which restarts the process.
const DEFAULT_SYSTEM_PROMPTS = currentSystemPrompts();

export const workshopRouter = Router();

workshopRouter.get('/defaults', requireAdmin, async (req, res, next) => {
  try {
    const sourceArticleId = typeof req.query.sourceArticleId === 'string' ? req.query.sourceArticleId : null;
    // The prompts the source article was made with, to compare with the latest (null: no debug data).
    const sourcePrompts = sourceArticleId ? await Workshop.getSystemPromptsForArticle(sourceArticleId) : null;

    const knownModels = {};
    for (const { id } of listProviders()) {
      knownModels[id] = await Workshop.getKnownModels(id);
    }

    res.json({
      providers: listProviders(),
      knownModels,
      systemPrompts: DEFAULT_SYSTEM_PROMPTS,
      systemPromptVersions: await lookupPromptVersions(DEFAULT_SYSTEM_PROMPTS),
      hasDebugData: Boolean(sourcePrompts),
      sourcePrompts,
      sourcePromptVersions: sourcePrompts ? await lookupPromptVersions(sourcePrompts) : null,
    });
  } catch (error) {
    next(error);
  }
});

workshopRouter.get('/runs', requireAdmin, async (req, res, next) => {
  try {
    res.json({ runs: await Workshop.listRuns() });
  } catch (error) {
    next(error);
  }
});

workshopRouter.get('/runs/:id', requireAdmin, async (req, res, next) => {
  try {
    const run = await Workshop.getRun(req.params.id);
    if (!run) throw new HttpError(404, 'run_not_found');
    // Status polling doesn't need the (potentially large) resultData blob —
    // just whether there is one yet.
    const { resultData, ...rest } = run;
    res.json({ run: { ...rest, hasResult: Boolean(resultData) } });
  } catch (error) {
    next(error);
  }
});

workshopRouter.get('/runs/:id/debug', requireAdmin, async (req, res, next) => {
  try {
    const resultData = await Workshop.getDebugDataForRun(req.params.id);
    if (!resultData) throw new HttpError(404, 'debug_data_not_found');
    res.type('html').send(buildDebugHtml(resultData));
  } catch (error) {
    next(error);
  }
});

/** Each stage's output for this run and, when it started from an article, for that article's original run. */
workshopRouter.get('/runs/:id/outputs', requireAdmin, async (req, res, next) => {
  try {
    const run = await Workshop.getRun(req.params.id);
    if (!run) throw new HttpError(404, 'run_not_found');
    const originalDebugData = run.sourceArticleId ? await Articles.getDebugDataForArticle(run.sourceArticleId) : null;
    const runPrompts = systemPromptsFromDebugData(run.resultData);
    const originalPrompts = originalDebugData ? systemPromptsFromDebugData(originalDebugData) : null;
    res.json({
      startStage: run.startStage,
      run: stageOutputs(run.resultData),
      original: stageOutputs(originalDebugData),
      prompts: {
        run: runPrompts,
        original: originalPrompts,
        runVersions: await lookupPromptVersions(runPrompts),
        originalVersions: originalPrompts ? await lookupPromptVersions(originalPrompts) : null,
      },
    });
  } catch (error) {
    next(error);
  }
});

workshopRouter.post('/runs', requireAdmin, async (req, res, next) => {
  try {
    const { sourceArticleId, claimText: claimTextInput, startStage, stageConfig } = req.body ?? {};

    if (!START_STAGES.includes(startStage)) {
      throw new HttpError(400, 'invalid_start_stage');
    }
    if (typeof stageConfig !== 'object' || stageConfig === null) {
      throw new HttpError(400, 'invalid_stage_config');
    }
    for (const stage of START_STAGES.filter((s) => s >= startStage)) {
      const cfg = stageConfig[String(stage)];
      if (!cfg?.provider || !cfg?.model) {
        throw new HttpError(400, `missing_stage_config_${stage}`);
      }
      try {
        getProviderAdapter(cfg.provider);
      } catch {
        throw new HttpError(400, 'unknown_provider');
      }
    }

    let sourceDebugData = null;
    let claimText = typeof claimTextInput === 'string' ? claimTextInput.trim() : '';
    if (sourceArticleId) {
      const sourceArticle = await Articles.getArticleById(sourceArticleId);
      if (!sourceArticle) throw new HttpError(404, 'source_article_not_found');
      if (!claimText) claimText = sourceArticle.claimText;
      if (startStage > 1) {
        sourceDebugData = await Articles.getDebugDataForArticle(sourceArticleId);
        if (!sourceDebugData) throw new HttpError(400, 'source_debug_missing');
      }
    }
    if (!claimText) throw new HttpError(400, 'missing_claim'); // from-scratch run with no sourceArticleId needs a typed claim

    const run = await Workshop.createRun({
      createdByUserId: req.user.id,
      sourceArticleId: sourceArticleId ?? null,
      claimText,
      startStage,
      stageConfig,
    });

    // Fire-and-forget: the HTTP response doesn't wait for the (potentially
    // minutes-long) pipeline run to finish — the frontend polls GET
    // /runs/:id for status instead.
    // Its own interaction context, so its token counts (and so its costs) are its own even when
    // other runs are going at the same time.
    runWithInteractionContext(
      { interactionId: run.id, visitorId: null, sessionId: null, trafficClass: 'workshop' },
      () => runWorkshopPipeline(run.id, { claimText, startStage, sourceDebugData, stageConfig })
    ).catch((error) => {
      console.error('[workshop] run failed unexpectedly:', error?.message ?? error);
    });

    res.status(201).json({ run });
  } catch (error) {
    next(error);
  }
});
