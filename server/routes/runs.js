/**
 * POST /api/run and its SSE progress stream, plus the small read-only endpoints the article and
 * home pages call: citation-link healing and the placeholder ideas.
 */

import { isBlocked, triageClaim } from '../../pipeline/router/index.js';
import { cleanTestimony } from '../../lib/testimony.js';
import crypto from 'crypto';
import { Router } from 'express';
import { runPipeline } from '../../pipeline/index.js';
import { getClientIp } from '../auth/password-gate.js';
import { listPlaceholderSuggestionTexts } from '../data/placeholder-suggestions.js';
import { recordSubmit, recordTimeToReady, recordInteractionStarted, recordInteractionComplete } from '../../lib/observability.js';
import { checkRunAbuse, decideVerboseSampling } from '../auth/identity.js';
import { tooManyRuns } from '../auth/run-limits.js';
import { runWithInteractionContext, setClaimText, getSummary, addTraceEvent } from '../../lib/interaction-context.js';
import { usageCost } from '../../lib/grok.js';
import { resolveLinks } from '../data/link-cache.js';
import { ensureOwner } from '../auth/accounts.js';
import { createArticle, markArticleUnfinished, mergeArticleData, replaceArticleData, saveDebugData } from '../data/articles.js';
import { recordVerdict, hasEditor } from '../data/listing.js';
import { noteVisitor } from '../data/repeat-visitors.js';
import { judgeClaim } from '../../pipeline/curation/index.js';
import {
  createPipelineRun,
  markPipelineRunReady,
  markPipelineRunDone,
  markPipelineRunError,
  getPipelineRun,
  claimPipelineRunRetry,
  countRunsToday,
  MAX_PIPELINE_RUN_RETRIES,
} from '../data/pipeline-runs.js';

import { activeRuns, createRunState, broadcastEvent, finishRun, progressCallbacks } from '../data/run-events.js';

/**
 * Registers a run in activeRuns and kicks off runPipeline for it, wiring
 * progress/ready/done/error broadcasting, article persistence, and the
 * durable pipeline_runs row. Shared between a fresh POST /api/run and the
 * automatic-retry path in handleApiStream (claimPipelineRunRetry) — both
 * need identical wiring; the only difference is who decided to call this
 * and whether runId already had a pipeline_runs row (either way, this
 * function's UPDATEs just find it and don't care how it got there).
 */
function startPipelineRun({ runId, ownerUserId, claim, testimony = [], personal = false, visitorId, sessionId, trafficClass, suspectedAbuse = false, duplicateRequest = false }) {
  const runState = createRunState(runId);

  recordSubmit(claim);
  recordInteractionStarted();
  const submittedAt = performance.now();
  // The editor judges the claim while the article is made, so the verdict (listed on the public
  // feeds or not) is in by the time the article is saved. Outside the run's interaction context: its
  // tokens aren't a pipeline stage's. Null on failure: the article stays pending (unlisted).
  const verdictPromise = hasEditor() && !personal
    ? judgeClaim(claim).catch((error) => {
        console.error('[listing] could not judge the claim:', error?.message ?? error);
        return null;
      })
    : Promise.resolve(null);
  let pipelineResult = null;
  let articleRow = null;
  let articlePersistedPromise = Promise.resolve();

  const { onProgress, onStepComplete } = progressCallbacks(runState, {
    onStep: (stepIndex, totalSteps, message, delta) =>
      addTraceEvent('pipeline_step', { step: stepIndex, total: totalSteps, name: message, ...delta }),
  });

  // Everything about the article is saved in order, each step after the one before it.
  const saveNext = (save) => {
    articlePersistedPromise = articlePersistedPromise.then(save).catch(async (error) => {
      console.error('[serve-site] failed to persist article:', error?.message ?? error);
      if (articleRow) return; // it's open already; the finished article is saved whole at the end
      await markPipelineRunError({ id: runId, errorMessage: 'Failed to save article' }).catch(() => {});
      broadcastEvent(runState, { type: 'error', message: 'Failed to save article' });
    });
  };

  const openArticle = async (articleData) => {
    const row = await createArticle({ ownerUserId, claimText: claim, articleData, ...(personal && { isPublic: false }) });
    articleRow = row;
    await markPipelineRunReady({ id: runId, articleId: row.id }).catch((error) =>
      console.error('[serve-site] failed to mark pipeline run ready:', error?.message ?? error)
    );
    broadcastEvent(runState, { type: 'ready', articleId: row.id, url: `/a/${row.id}` });
  };

  // The page opens with the headline, photo and intro, while the rest is still being written: the
  // article is saved with `writing: true`, and each section as it's finished (the page asks for
  // them). It isn't listed on the public feeds until it's whole.
  let openedEarly = false;
  const onPageOpen = (readySlug, articleData) => {
    openedEarly = true;
    recordTimeToReady(performance.now() - submittedAt, readySlug);
    saveNext(() => openArticle(articleData));
  };
  const onDraft = (pieces) => saveNext(() => articleRow && mergeArticleData(articleRow.id, pieces));

  // The whole article. Saved right here, not after runPipeline's whole promise resolves: that
  // doesn't settle until after step 7 (counterarguments).
  const onPageReady = (readySlug, articleData) => {
    if (!openedEarly) recordTimeToReady(performance.now() - submittedAt, readySlug);
    saveNext(async () => {
      if (articleRow) await replaceArticleData(articleRow.id, articleData);
      else await openArticle(articleData);
      recordVerdict(articleRow.id, verdictPromise, articleData.headline);
    });
  };

  // The counterarguments (RealityCheck's alerts) are saved the moment they're
  // written, not when the whole run settles: what's left after them (the image
  // embedding backfill) can take a while. A new article's page polls for them.
  let counterargumentsMerged = null;
  const onCounterarguments = (counterarguments) => {
    counterargumentsMerged = articlePersistedPromise.then(async () => {
      if (!articleRow) return false;
      try {
        await mergeArticleData(articleRow.id, { counterarguments });
        broadcastEvent(runState, { type: 'counterarguments', articleId: articleRow.id });
        return true;
      } catch (mergeError) {
        console.error('[serve-site] failed to merge counterarguments:', mergeError?.message ?? mergeError);
        return false;
      }
    });
  };

  function completeInteraction(success) {
    const summary = getSummary();
    const costUsd = usageCost(summary.tokenUsage);
    recordInteractionComplete({
      interactionId: summary.interactionId,
      visitorId: summary.visitorId,
      sessionId: summary.sessionId,
      trafficClass: summary.trafficClass,
      success,
      durationMs: performance.now() - submittedAt,
      stageRows: pipelineResult?.stageRows ?? [],
      tokenUsage: summary.tokenUsage,
      costUsd,
      llm: summary.llm,
      external: summary.external,
      suspectedAbuse,
      duplicateRequest,
      claimLength: claim.length,
      verbose: summary.verbose,
      claimText: summary.claimText,
      events: summary.events,
    });
  }

  runWithInteractionContext({ interactionId: runId, visitorId, sessionId, trafficClass }, () => {
    setClaimText(claim);
    decideVerboseSampling({ visitorId });

    return runPipeline(claim, { testimony, onProgress, onStepComplete, onPageOpen, onDraft, onPageReady, onCounterarguments })
      .then(async (result) => {
        pipelineResult = result;
        completeInteraction(true);
        await markPipelineRunDone(runId).catch((error) =>
          console.error('[serve-site] failed to mark pipeline run done:', error?.message ?? error)
        );
        broadcastEvent(runState, { type: 'done' });
      })
      .catch(async (pipelineError) => {
        console.error('[serve-site] pipeline error:', pipelineError);
        completeInteraction(false);
        const message = pipelineError?.message ?? 'Pipeline failed';
        await markPipelineRunError({ id: runId, errorMessage: message }).catch((error) =>
          console.error('[serve-site] failed to mark pipeline run error:', error?.message ?? error)
        );
        broadcastEvent(runState, { type: 'error', message });
        // It broke down with the page already open: the page says so instead of waiting for the rest.
        saveNext(() => articleRow && markArticleUnfinished(articleRow.id));
      })
      .finally(async () => {
        // Guarantees articleRow is settled (not just "probably settled by
        // now" — see articlePersistedPromise above) before deciding whether
        // there's a row to merge counterarguments into.
        await articlePersistedPromise;
        const alreadyMerged = counterargumentsMerged ? await counterargumentsMerged : false;
        if (articleRow && pipelineResult?.counterarguments && !alreadyMerged) {
          try {
            await mergeArticleData(articleRow.id, { counterarguments: pipelineResult.counterarguments });
            broadcastEvent(runState, { type: 'counterarguments', articleId: articleRow.id });
          } catch (mergeError) {
            console.error('[serve-site] failed to merge counterarguments:', mergeError?.message ?? mergeError);
          }
        }
        // Durable copy of the pipeline debug data, so an admin can view it
        // after this process's on-disk caches are gone (e.g. after the next
        // Railway redeploy) — see schema.js's pipelineDebug table. Never
        // blocks/affects the run's own outcome, same spirit as the
        // counterarguments merge above.
        if (articleRow && pipelineResult?.debugData) {
          try {
            await saveDebugData(articleRow.id, pipelineResult.debugData);
          } catch (debugSaveError) {
            console.error('[serve-site] failed to persist debug data:', debugSaveError?.message ?? debugSaveError);
          }
        }
        finishRun(runId, runState);
      });
  });

  return runState;
}

/**
 * POST /api/run { claim }
 * Starts runPipeline in the background and returns { runId }. Progress, and
 * the onPageReady signal, are streamed via /api/stream/:runId.
 *
 * Behavior change from before this feature: the generated article's
 * permanent identity is now a Postgres `articles` row (owner + real UUID),
 * not a static HTML file keyed by slug — see the plan's "Deliberate behavior
 * change" note. ensureOwner() is the one place a guest identity gets
 * provisioned (see auth/accounts.js).
 */
/** Longer than any claim worth proving (the box on the page stops there too). */
const MAX_CLAIM = 500;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** If run `runId` exists, answers with it (or 409 if it's someone else's)
 * and returns true. */
async function sendExistingRun(runId, ownerUserId, response) {
  const existing = await getPipelineRun(runId).catch(() => null);
  if (!existing) return false;
  if (existing.ownerUserId !== ownerUserId) response.status(409).json({ error: 'request_id_taken' });
  else response.json({ runId });
  return true;
}

async function handleApiRun(request, response) {
  const claim = typeof request.body?.claim === 'string' ? request.body.claim.trim().slice(0, MAX_CLAIM) : '';
  if (!claim) {
    response.status(400).json({ error: 'missing_claim' });
    return;
  }

  // Personal claims (pipeline/router/): what the claimant told us, and the article stays off
  // the public feeds (it opens by its link, for sending to the people in it).
  const testimony = cleanTestimony(request.body?.testimony);
  const personal = request.body?.personal === true || testimony.length > 0;

  if (isBlocked(claim)) {
    response.status(422).json({ error: 'declined', message: "This is one we won't write." });
    return;
  }

  // The browser names each submit (requestId) and sends the same name if it
  // retries one whose answer got lost: that gets the run already started,
  // never a second one (nor a refusal for asking too often).
  const requestId = typeof request.body?.requestId === 'string' && UUID_PATTERN.test(request.body.requestId) ? request.body.requestId.toLowerCase() : null;
  const owner = await ensureOwner(request, response);
  noteVisitor(request);
  if (requestId && (await sendExistingRun(requestId, owner.id, response))) return;

  const { visitorId, sessionId, trafficClassBase } = request.identity;
  const clientIp = getClientIp(request);
  const { suspectedAbuse, duplicateRequest } = checkRunAbuse({ visitorId, ip: clientIp, claim });
  // A visitor tripping the abuse heuristics gets reclassified even if their cookie made
  // them look like a normal browser session.
  const trafficClass = suspectedAbuse ? 'suspicious_api' : trafficClassBase;

  const refusal = await tooManyRuns({ suspectedAbuse, countToday: countRunsToday });
  if (refusal) {
    response.status(429).json({ error: refusal.code, message: refusal.message });
    return;
  }

  const interactionId = requestId ?? crypto.randomUUID();
  try {
    // Durable record of this run, so a reconnect that lands on a different
    // process (this one restarted mid-run — a deploy, a crash) can be
    // recovered instead of stranded on a bare 404 the client retries
    // forever. See handleApiStream's DB fallback and schema.js's
    // pipelineRuns docstring — claimText is kept specifically so an
    // interrupted run can be auto-retried from scratch, not just reported.
    await createPipelineRun({ id: interactionId, ownerUserId: owner.id, claimText: claim, personal, testimony });
  } catch (error) {
    // The same submit arriving twice at once: the other one started it.
    if (requestId && (error?.code ?? error?.cause?.code) === '23505' && (await sendExistingRun(requestId, owner.id, response))) return;
    console.error('[serve-site] failed to record pipeline run:', error?.message ?? error);
  }

  response.json({ runId: interactionId });

  startPipelineRun({
    runId: interactionId,
    ownerUserId: owner.id,
    claim,
    testimony,
    personal,
    visitorId,
    sessionId,
    trafficClass,
    suspectedAbuse,
    duplicateRequest,
  });
}

/** Writes SSE headers, replays the given terminal event(s), and ends the
 * response — for the two DB-fallback cases that have nothing left to
 * stream live (already finished, or genuinely failed). */
function respondWithSynthesizedEvents(response, events) {
  response.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  response.flushHeaders?.();
  response.write(': connected\n\n');
  for (const event of events) {
    response.write(`data: ${JSON.stringify(event)}\n\n`);
  }
  response.end();
}

async function handleApiStream(request, response) {
  const runId = request.params.runId;
  let runState = activeRuns.get(runId);

  if (!runState) {
    // Not in this process's memory — either runId never existed, or (the
    // case this exists for) it was running on a process that's since died
    // (a deploy, a crash) and this is a fresh one. Falls back to the
    // durable pipeline_runs row instead of a bare 404, which is what used
    // to send the client's EventSource into a silent, permanent retry loop.
    let run;
    try {
      run = await getPipelineRun(runId);
    } catch (error) {
      console.error('[serve-site] failed to look up persisted pipeline run:', error?.message ?? error);
    }
    if (!run) {
      response.status(404).type('text/plain').send('Unknown runId');
      return;
    }

    if (run.status === 'ready' || run.status === 'done') {
      respondWithSynthesizedEvents(response, [
        { type: 'ready', articleId: run.articleId, url: `/a/${run.articleId}` },
        { type: 'done' },
      ]);
      return;
    }

    if (run.status === 'error') {
      respondWithSynthesizedEvents(response, [{ type: 'error', message: run.errorMessage || 'Pipeline failed' }]);
      return;
    }

    // status === 'running' with nobody's activeRuns owning it: singleton
    // deploys mean there's never a second live process that could still
    // legitimately own it, so this can only mean it was interrupted.
    // Recover automatically rather than just reporting that: restart the
    // whole pipeline from scratch under the same runId. claimPipelineRunRetry
    // is one atomic UPDATE, so if several reconnects land at once (multiple
    // tabs, the browser's own EventSource retry racing a manual refresh),
    // only one of them actually restarts it.
    const claimed = await claimPipelineRunRetry(runId).catch((error) => {
      console.error('[serve-site] failed to claim pipeline run retry:', error?.message ?? error);
      return null;
    });

    if (claimed) {
      console.error(`[serve-site] auto-retrying interrupted run ${runId} (attempt ${claimed.retryCount + 1})`);
      runState = startPipelineRun({
        runId,
        ownerUserId: claimed.ownerUserId,
        claim: claimed.claimText,
        testimony: cleanTestimony(claimed.testimony),
        personal: claimed.personal,
        visitorId: request.identity.visitorId,
        sessionId: request.identity.sessionId,
        trafficClass: request.identity.trafficClassBase,
      });
      // Falls through to the live-streaming path below with the freshly
      // started runState, exactly as if it had been found in activeRuns.
    } else {
      // Retries exhausted (or another concurrent reconnect just claimed
      // this attempt — vanishingly small window; worst case this request
      // reports an error while that one silently succeeds for whichever
      // tab stays connected).
      const message =
        run.retryCount >= MAX_PIPELINE_RUN_RETRIES
          ? 'This article could not be generated after several attempts. Please try again later.'
          : 'This run was interrupted. Please try again.';
      respondWithSynthesizedEvents(response, [{ type: 'error', message }]);
      return;
    }
  }

  response.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  response.flushHeaders?.();
  response.write(': connected\n\n');

  for (const bufferedEvent of runState.events) {
    response.write(`data: ${JSON.stringify(bufferedEvent)}\n\n`);
  }

  if (runState.finished) {
    response.end();
    return;
  }

  runState.subscribers.add(response);
  request.on('close', () => {
    runState.subscribers.delete(response);
  });
}

/**
 * POST /api/link-status { urls: string[] }
 * Citation-link healing (see link-cache.js): answers { [url]: archiveUrl | null } for the links
 * known to be dead, null meaning no archive copy. Any failure returns an empty object, leaving the
 * page's links exactly as rendered.
 */
async function handleApiLinkStatus(request, response) {
  const urls = Array.isArray(request.body?.urls)
    ? request.body.urls.filter((u) => typeof u === 'string').slice(0, 300)
    : [];
  if (urls.length === 0) {
    response.json({});
    return;
  }
  const resolved = await resolveLinks(urls);
  response.json(Object.fromEntries(resolved));
}

/** Pipeline runs this process is still working on; the graceful shutdown waits for them. */
export function pipelineRunsInFlight() {
  return [...activeRuns.values()].filter((run) => !run.finished).length;
}

export const runsRouter = Router();
runsRouter.post('/run', (req, res, next) => handleApiRun(req, res).catch(next));
// Before a run: whether to write the article straight away or answer first (pipeline/router/).
runsRouter.post('/triage', async (req, res, next) => {
  try {
    const claim = typeof req.body?.claim === 'string' ? req.body.claim.trim().slice(0, MAX_CLAIM) : '';
    if (!claim) return res.status(400).json({ error: 'missing_claim' });
    res.json(await triageClaim(claim));
  } catch (error) {
    next(error);
  }
});
runsRouter.get('/stream/:runId', (req, res, next) => handleApiStream(req, res).catch(next));
runsRouter.post('/link-status', (req, res, next) => handleApiLinkStatus(req, res).catch(next));
// Read-only list of example beliefs for the belief input's animated
// placeholder (the React BeliefForm). No admin auth
// needed, same as the config file this replaced; still behind the
// site-wide password gate above, like every other route down here.
runsRouter.get('/placeholder-suggestions', async (req, res, next) => {
  try {
    const suggestions = await listPlaceholderSuggestionTexts();
    res.json({ suggestions });
  } catch (error) {
    next(error);
  }
});
