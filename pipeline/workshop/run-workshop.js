/**
 * Runs one Workshop workbench stage (pipeline/workshop/stages.js) with the given provider, model
 * and system prompt. Its input is the stage before it: the workbench's own output when it has one,
 * otherwise the source article's. The result is merged into the workbench's resultData (the
 * debug-data shape) and its stage state.
 *
 * Deliberately separate from pipeline/index.js's runPipeline() — that is the live, production
 * idea-submission path and must never be put at risk by this admin-only tool. Nothing here
 * touches disk: every stage function is called with no slug, and onRawCapture collects the raw
 * LLM input/output those functions would otherwise only write to files.
 */

import { generateAngles } from '../stages/conspirator/index.js';
import { fetchWiki } from '../stages/wiki_searcher/index.js';
import { filterWiki } from '../stages/wiki_filterer/index.js';
import { extract } from '../stages/ref_extractor/index.js';
import { generateArticle } from '../stages/tabloid_generator/index.js';
import { generateCounterarguments } from '../stages/counterarguer/index.js';
import { parseJsonFromLlmResponse } from '../../lib/parse-json.js';
import { getTokenUsage, resetTokenUsage, computeCost } from '../../lib/grok.js';
import * as Workshop from '../../server/data/workshop.js';
import { workbenchStage, normalizeStageState } from './stages.js';

let runsInFlight = 0;

/** Workshop stages this process is still running (the server waits for them on shutdown). */
export function workshopRunsInFlight() {
  return runsInFlight;
}

/** Runs one stage's work, measuring its tokens, cost and time. resetTokenUsage()/getTokenUsage()
 * are process-wide, so this brackets exactly this stage's calls. */
async function measured(model, fn) {
  resetTokenUsage();
  const start = performance.now();
  const patch = await fn();
  const usage = getTokenUsage();
  return {
    patch,
    metrics: {
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      cost: model ? computeCost(usage, model).totalCost : 0,
      timeMs: performance.now() - start,
    },
  };
}

/** The stage's work: its input (from `input`, debug-data shaped) in, debug-data fields out. */
async function runStageWork(key, { claimText, input, config }) {
  switch (key) {
    case 'conspirator': {
      const raw = {};
      const conspiracy = await generateAngles(claimText, {
        model: config.model,
        systemPrompt: config.systemPrompt,
        onRawCapture: ({ rawInput, rawOutput }) => Object.assign(raw, { rawInput, rawOutput }),
      });
      return { conspiracy, conspiratorRawInput: raw.rawInput ?? null, conspiratorRawOutput: raw.rawOutput ?? null };
    }
    case 'citations': {
      const conspiracy = structuredClone(input.conspiracy);
      const wikisFetched = await fetchWiki(conspiracy);
      const fetchedSnapshot = structuredClone(wikisFetched);
      const wikisFiltered = await filterWiki(conspiracy, wikisFetched);
      const filteredSnapshot = structuredClone(wikisFiltered);
      const { extracted, stats } = await extract(conspiracy, wikisFiltered);
      return {
        wikisFetched: fetchedSnapshot,
        wikisFiltered: filteredSnapshot,
        extracted,
        linkStats: stats?.linkReport ?? null,
      };
    }
    case 'tabloid': {
      const raw = {};
      await generateArticle(claimText, input.extracted, null, {
        model: config.model,
        systemPrompt: config.systemPrompt,
        onRawCapture: ({ rawInput, rawOutput }) => Object.assign(raw, { rawInput, rawOutput }),
      });
      return { tabloidRawInput: raw.rawInput ?? null, tabloidRawOutput: raw.rawOutput ?? null };
    }
    case 'counterarguer': {
      const parsed = parseJsonFromLlmResponse(input.tabloidRawOutput);
      const article = parsed.article ?? parsed;
      if (!(article?.sections ?? []).length) throw new Error('The article has no sections to rebut.');
      const raw = {};
      await generateCounterarguments(article, claimText, null, {
        model: config.model,
        systemPrompt: config.systemPrompt,
        onRawCapture: ({ rawInput, rawOutput }) => Object.assign(raw, { rawInput, rawOutput }),
      });
      return { counterarguerRawInput: raw.rawInput ?? null, counterarguerRawOutput: raw.rawOutput ?? null };
    }
    default:
      throw new Error(`Unknown stage ${key}`);
  }
}

/**
 * Runs a stage that startStageRun() has already marked running. Never throws: a failure is stored
 * on the stage.
 *
 * @param {string} runId
 * @param {string} key - A WORKBENCH_STAGES key
 * @param {object} params
 * @param {object|null} params.sourceDebugData - The source article's pipeline debug data
 * @param {{ provider?: string, model?: string, systemPrompt?: string }} params.config - Unused by citations
 */
export async function runWorkshopStage(runId, key, { sourceDebugData, config }) {
  runsInFlight += 1;
  try {
    const stage = workbenchStage(key);
    const run = await Workshop.getRun(runId);
    const stageState = normalizeStageState(run);
    const resultData = run.resultData ?? { slug: `workshop-${runId}` };

    const upstreamOutput = stage.upstream ? stageState.stages?.[stage.upstream]?.output : null;
    const inputFrom = stage.upstream ? (upstreamOutput ? 'run' : 'original') : 'claim';
    const input = inputFrom === 'run' ? resultData : sourceDebugData;
    if (stage.upstream && !input) throw new Error(`Nothing to run on: run ${workbenchStage(stage.upstream).name} first.`);

    const model = stage.llm ? config.model : null;
    const { patch, metrics } = await measured(model, () => runStageWork(key, { claimText: run.claimText, input, config }));

    const seq = (stageState.seq ?? 0) + 1;
    const statsRow = { stage: stage.number, name: stage.name, model, ...metrics };
    const otherStats = (resultData.runStats?.stages ?? []).filter((row) => row.stage !== stage.number);
    await Workshop.finishStageRun(runId, {
      resultData: {
        ...resultData,
        ...patch,
        runStats: { stages: [...otherStats, statsRow].sort((a, b) => a.stage - b.stage) },
      },
      stageState: {
        ...stageState,
        seq,
        stages: {
          ...stageState.stages,
          [key]: {
            status: 'done',
            error: null,
            output: {
              seq,
              inputSeq: upstreamOutput?.seq ?? 0,
              inputFrom,
              provider: stage.llm ? config.provider : null,
              model,
              systemPrompt: stage.llm ? config.systemPrompt : null,
              ...metrics,
              finishedAt: new Date().toISOString(),
            },
          },
        },
      },
    });
    if (stage.llm && config.provider && config.model) {
      // A model that completed its stage is offered in the dropdown from now on.
      await Workshop.rememberKnownModel(config.provider, config.model).catch(() => {});
    }
  } catch (error) {
    await Workshop.failStageRun(runId, key, error?.message ?? String(error)).catch(() => {});
  } finally {
    runsInFlight -= 1;
  }
}
