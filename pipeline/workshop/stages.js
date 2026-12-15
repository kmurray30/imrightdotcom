/**
 * The Workshop workbench's stages, in pipeline order. Each runs on its own, when an admin asks,
 * and takes its input from the stage before it: that stage's workbench output if it has one,
 * otherwise the source article's original output. Plain data and pure functions only: the server
 * runs stages (run-workshop.js) and the page shows them (client/src/pages/WorkshopPage.jsx keeps
 * a copy of the list).
 */

import { systemPromptsFromDebugData } from './prompts.js';

export const WORKBENCH_STAGES = [
  { key: 'conspirator', number: 1, name: 'Conspirator', llm: true, upstream: null },
  // Stages 2–4 (Wikipedia search, filter, citation extraction) run together: no model, no prompt.
  { key: 'citations', number: 2, name: 'Citations', llm: false, upstream: 'conspirator' },
  { key: 'tabloid', number: 5, name: 'Tabloid generator', llm: true, upstream: 'citations' },
  { key: 'counterarguer', number: 7, name: 'Counterarguer', llm: true, upstream: 'tabloid' },
];

export function workbenchStage(key) {
  return WORKBENCH_STAGES.find((stage) => stage.key === key) ?? null;
}

/** Whether debug data (an article's or a workbench's) holds a stage's output. */
export function hasStageOutput(debugData, key) {
  if (!debugData) return false;
  switch (key) {
    case 'conspirator':
      return Boolean(debugData.conspiracy);
    case 'citations':
      return Boolean(debugData.extracted);
    case 'tabloid':
      return Boolean(debugData.tabloidRawOutput);
    case 'counterarguer':
      return Boolean(debugData.counterarguerRawOutput);
    default:
      return false;
  }
}

/**
 * Where a stage would take its input from now: 'run' (the workbench's own upstream output),
 * 'original' (the source article's), 'claim' (the conspirator needs only the claim), or null
 * when there is nothing to run it on yet.
 */
export function stageInputSource(key, stageState, originalDebugData) {
  const { upstream } = workbenchStage(key);
  if (!upstream) return 'claim';
  if (stageState?.stages?.[upstream]?.output) return 'run';
  if (hasStageOutput(originalDebugData, upstream)) return 'original';
  return null;
}

/**
 * Whether a stage's workbench output was made from an upstream output that has since changed (or
 * from the original's, when the workbench now has its own upstream output).
 */
export function isStageOutputStale(key, stageState) {
  const { upstream } = workbenchStage(key);
  const output = stageState?.stages?.[key]?.output;
  if (!upstream || !output) return false;
  const upstreamOutput = stageState.stages?.[upstream]?.output;
  if (output.inputFrom === 'run') return output.inputSeq !== upstreamOutput?.seq;
  return Boolean(upstreamOutput);
}

/**
 * A run's stage state. Runs from before the workbench (one pipeline run from a start stage, with
 * no stage_state) get one derived from what they stored: the stages they ran are their outputs,
 * and the stages before their start stage came from the original.
 */
export function normalizeStageState(run) {
  if (run.stageState?.stages && Object.keys(run.stageState.stages).length > 0) return run.stageState;
  const result = run.resultData;
  const published = run.stageState?.published ? { published: run.stageState.published } : {};
  if (!result || !run.startStage) return { seq: 0, stages: {}, ...published };
  const prompts = systemPromptsFromDebugData(result);
  const stages = {};
  for (const stage of WORKBENCH_STAGES) {
    if (stage.number < run.startStage || !hasStageOutput(result, stage.key)) continue;
    const config = run.stageConfig?.[String(stage.number)] ?? {};
    const upstreamRan = stage.upstream && stages[stage.upstream];
    stages[stage.key] = {
      status: 'done',
      output: {
        seq: 0,
        inputSeq: 0,
        inputFrom: stage.upstream ? (upstreamRan ? 'run' : 'original') : 'claim',
        provider: config.provider ?? null,
        model: config.model ?? null,
        systemPrompt: stage.llm ? prompts[stage.number] ?? config.systemPrompt ?? null : null,
      },
    };
  }
  return { seq: 0, stages, ...published };
}
