/**
 * Admin-only Workshop API: workbenches where each pipeline stage (pipeline/workshop/stages.js) is
 * run on its own, with a chosen provider, model and system prompt, beside the source article's
 * original output. Mounted at /api/workshop in server/index.js. Every route behind requireAdmin —
 * see that module's docstring for why a non-admin gets 404, not 403.
 */

import crypto from 'crypto';
import { Router } from 'express';
import { requireAdmin } from '../auth/require-admin.js';
import { HttpError } from '../http-error.js';
import { buildHtml as buildDebugHtml } from '../../pipeline/debug-view/index.js';
import * as Workshop from '../data/workshop.js';
import * as Articles from '../data/articles.js';
import { defaultProvider, fullModelId, listProviders, siteModels } from '../../pipeline/workshop/providers/index.js';
import { runWorkshopStage, workshopLiveOutput } from '../../pipeline/workshop/run-workshop.js';
import { stageOutputs } from '../../pipeline/workshop/outputs.js';
import { pickHeroPhoto } from '../../lib/hero-photo/index.js';
import { runWithInteractionContext } from '../../lib/interaction-context.js';
import { currentSystemPrompts, systemPromptsFromDebugData } from '../../pipeline/workshop/prompts.js';
import { workbenchStage, normalizeStageState, stageInputSource } from '../../pipeline/workshop/stages.js';
import { lookupPromptVersions, recordPromptVersions } from '../data/prompt-versions.js';
import { publishPlan, publishedDebugData } from '../../pipeline/workshop/publish.js';
import { parseJsonFromLlmResponse } from '../../lib/parse-json.js';
import { slugify } from '../../pipeline/utils.js';
import {
  buildArticleData,
  condenseForLlm,
  fetchAndDownloadImages,
  flattenAndDedupeCitations,
} from '../../pipeline/stages/tabloid_generator/index.js';
import { withHeadline, writeHeadline, writeHeadlineFromPlan } from '../../pipeline/stages/headline_writer/index.js';

// Read once: prompt changes ship with a deploy, which restarts the process.
const DEFAULT_SYSTEM_PROMPTS = currentSystemPrompts();

export const workshopRouter = Router();

/** The page's starting point: providers, models and the latest prompts, plus — for a source
 * article — its claim, the prompts it was made with and what each of its stages produced. */
workshopRouter.get('/defaults', requireAdmin, async (req, res, next) => {
  try {
    const sourceArticleId = typeof req.query.sourceArticleId === 'string' ? req.query.sourceArticleId : null;
    const sourceArticle = sourceArticleId ? await Articles.getArticleById(sourceArticleId) : null;
    const sourceDebugData = sourceArticle ? await Articles.getDebugDataForArticle(sourceArticle.id) : null;
    const sourcePrompts = sourceDebugData ? systemPromptsFromDebugData(sourceDebugData) : null;

    const knownModels = {};
    for (const { id } of listProviders()) {
      knownModels[id] = [...new Set([...siteModels(id), ...(await Workshop.getKnownModels(id))])];
    }

    res.json({
      providers: listProviders(),
      defaultProvider: defaultProvider(),
      knownModels,
      systemPrompts: DEFAULT_SYSTEM_PROMPTS,
      systemPromptVersions: await lookupPromptVersions(DEFAULT_SYSTEM_PROMPTS),
      sourceArticle: sourceArticle ? { id: sourceArticle.id, claimText: sourceArticle.claimText } : null,
      hasDebugData: Boolean(sourceDebugData),
      sourcePrompts,
      sourcePromptVersions: sourcePrompts ? await lookupPromptVersions(sourcePrompts) : null,
      original: stageOutputs(sourceDebugData),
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

/** Status and stage state, for polling: not the (potentially large) resultData blob. While a stage
 * runs, `live` is what it has written so far. */
workshopRouter.get('/runs/:id', requireAdmin, async (req, res, next) => {
  try {
    const run = await Workshop.getRun(req.params.id);
    if (!run) throw new HttpError(404, 'run_not_found');
    const { resultData, stageState, ...rest } = run;
    const normalized = normalizeStageState(run);
    res.json({
      run: {
        ...rest,
        hasResult: Boolean(resultData),
        stageState: normalized,
        // Only a workbench made from an article can replace it.
        publish: run.sourceArticleId ? publishPlan(normalized) : null,
      },
      live: run.status === 'running' ? workshopLiveOutput(run.id) : null,
    });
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

/** What each stage of this workbench produced (only stages its stageState says it ran count). */
workshopRouter.get('/runs/:id/outputs', requireAdmin, async (req, res, next) => {
  try {
    const run = await Workshop.getRun(req.params.id);
    if (!run) throw new HttpError(404, 'run_not_found');
    res.json({ run: stageOutputs(run.resultData) });
  } catch (error) {
    next(error);
  }
});

/** Creates a workbench for a source article or a typed claim. Nothing runs until a stage is asked for. */
workshopRouter.post('/runs', requireAdmin, async (req, res, next) => {
  try {
    const { sourceArticleId, claimText: claimTextInput } = req.body ?? {};
    let claimText = typeof claimTextInput === 'string' ? claimTextInput.trim() : '';
    if (sourceArticleId) {
      const sourceArticle = await Articles.getArticleById(sourceArticleId);
      if (!sourceArticle) throw new HttpError(404, 'source_article_not_found');
      claimText = sourceArticle.claimText;
    }
    if (!claimText) throw new HttpError(400, 'missing_claim');

    const run = await Workshop.createRun({ createdByUserId: req.user.id, sourceArticleId: sourceArticleId ?? null, claimText });
    res.status(201).json({ run });
  } catch (error) {
    next(error);
  }
});

/**
 * Runs one stage, in the background: answers 202 at once, and the page polls GET /runs/:id. One
 * stage at a time per workbench (409 stage_running otherwise).
 */
workshopRouter.post('/runs/:id/stages/:stage', requireAdmin, async (req, res, next) => {
  try {
    const stage = workbenchStage(req.params.stage);
    if (!stage) throw new HttpError(404, 'unknown_stage');
    const run = await Workshop.getRun(req.params.id);
    if (!run) throw new HttpError(404, 'run_not_found');

    let config = {};
    if (stage.llm) {
      const { provider, model, systemPrompt } = req.body ?? {};
      if (!provider || !model) throw new HttpError(400, 'missing_model');
      try {
        config = { provider, model: fullModelId(provider, model), systemPrompt };
      } catch {
        throw new HttpError(400, 'unknown_provider');
      }
      if (typeof systemPrompt !== 'string' || !systemPrompt.trim()) throw new HttpError(400, 'missing_system_prompt');
    }

    const sourceDebugData = run.sourceArticleId ? await Articles.getDebugDataForArticle(run.sourceArticleId) : null;
    if (!stageInputSource(stage.key, normalizeStageState(run), sourceDebugData)) throw new HttpError(400, 'missing_input');

    const started = await Workshop.startStageRun(run.id, stage.key);
    if (!started) throw new HttpError(409, 'stage_running');

    // Fire-and-forget: a stage can take minutes. Its own interaction context, so its token counts
    // (and so its costs) are its own even when other runs are going at the same time.
    runWithInteractionContext({ interactionId: run.id, visitorId: null, sessionId: null, trafficClass: 'workshop' }, () =>
      runWorkshopStage(run.id, stage.key, { sourceDebugData, config })
    ).catch((error) => {
      console.error('[workshop] stage failed unexpectedly:', error?.message ?? error);
    });

    res.status(202).json({ run: { id: run.id, status: 'running' } });
  } catch (error) {
    next(error);
  }
});

/**
 * Replaces the source article's live content with this workbench's output (rules:
 * pipeline/workshop/publish.js). The new article gets a fresh slug, so its images (fetched here, as
 * the pipeline's stage 6 would) never collide with the old ones. Its debug data is updated to
 * match, so the Workshop's "original" (and the prompt history) is what is live now.
 */
workshopRouter.post('/runs/:id/publish', requireAdmin, async (req, res, next) => {
  try {
    const run = await Workshop.getRun(req.params.id);
    if (!run) throw new HttpError(404, 'run_not_found');
    if (!run.sourceArticleId) throw new HttpError(400, 'no_source_article');
    if (run.status === 'running') throw new HttpError(409, 'stage_running');
    const article = await Articles.getArticleById(run.sourceArticleId);
    if (!article) throw new HttpError(404, 'source_article_not_found');

    const stageState = normalizeStageState(run);
    const plan = publishPlan(stageState);
    if (!plan.ok) throw new HttpError(400, 'nothing_to_publish');

    const resultData = run.resultData ?? {};
    const sourceDebugData = await Articles.getDebugDataForArticle(run.sourceArticleId);
    const rebuttals = plan.includesRebuttals
      ? (stageOutputs(resultData).counterarguer?.sections ?? []).map((section) => ({
          type: section.type ?? '',
          blurb: section.blurb ?? '',
          analysis: section.analysis ?? '',
        }))
      : null;

    let slug = null;
    if (plan.replacesArticle) {
      const parsed = parseJsonFromLlmResponse(resultData.tabloidRawOutput);
      let content = parsed.article ?? parsed;
      if (!content.photo_query && parsed.plan?.photo_query) content.photo_query = parsed.plan.photo_query;
      // The article's writer doesn't write its headline (pipeline/stages/headline_writer does).
      if (!content.headline) {
        const written = await (parsed.plan ? writeHeadlineFromPlan(parsed.plan, run.claimText) : writeHeadline(content, run.claimText)).catch(() => null);
        content = withHeadline(content, written ?? article.articleData?.headline ?? run.claimText);
      }
      // Runs from before tabloidCitations was saved: rebuild them from the citations the tabloid
      // ran on (the plan guarantees they are still that stage's latest).
      const tabloidInput = stageState.stages.tabloid.output.inputFrom === 'run' ? resultData : sourceDebugData;
      const citations = resultData.tabloidCitations ?? condenseForLlm(flattenAndDedupeCitations(tabloidInput?.extracted ?? {}));
      slug = `${slugify(run.claimText)}-${crypto.randomBytes(4).toString('hex')}`;
      const images = await fetchAndDownloadImages(content, slug, { hero: (await pickHeroPhoto(run.claimText))?.photo }).catch((error) => {
        console.error('[workshop] publish: images failed:', error?.message ?? error);
        return new Map();
      });
      const articleData = buildArticleData({
        slug,
        topic: run.claimText,
        article: content,
        condensed: citations,
        images: Object.fromEntries(images),
      });
      await Articles.replaceArticleData(article.id, rebuttals ? { ...articleData, counterarguments: rebuttals } : articleData);
    } else {
      await Articles.mergeArticleData(article.id, { counterarguments: rebuttals });
    }

    const debugData = publishedDebugData({ sourceDebugData, resultData, plan, slug });
    await Articles.saveDebugData(article.id, debugData);
    await recordPromptVersions(systemPromptsFromDebugData(debugData)).catch((error) =>
      console.error('[workshop] publish: could not record prompt versions:', error?.message ?? error)
    );
    const published = { at: new Date().toISOString(), seqs: plan.seqs };
    await Workshop.markPublished(run.id, published);
    res.json({ articleId: article.id, published });
  } catch (error) {
    next(error);
  }
});
