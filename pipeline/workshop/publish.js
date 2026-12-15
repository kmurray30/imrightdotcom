/**
 * Publishing a workbench: replacing its source article's live content with what the workbench
 * made. Pure rules here (what would be published, and the article's new debug data); the route in
 * server/routes/workshop.js does the writes.
 *
 * - The workbench's Tabloid Generator output, if it has one, replaces the article. Its rebuttals go
 *   with it only if the workbench's Counterarguer ran on that very output; otherwise the article
 *   goes out with none (the old ones answer sections that are gone).
 * - With no tabloid of its own, a workbench whose Counterarguer ran on the original article
 *   replaces just the rebuttals.
 * - Whatever is published must be current: every stage it was made from (this workbench's) must
 *   be made from the latest output of the stage before it.
 */

import { WORKBENCH_STAGES, workbenchStage, isStageOutputStale } from './stages.js';

/** The debug-data fields each workbench stage writes (see run-workshop.js). */
export const STAGE_FIELDS = {
  conspirator: ['conspiracy', 'conspiratorRawInput', 'conspiratorRawOutput'],
  citations: ['wikisFetched', 'wikisFiltered', 'extracted', 'linkStats'],
  tabloid: ['tabloidRawInput', 'tabloidRawOutput', 'tabloidCitations'],
  counterarguer: ['counterarguerRawInput', 'counterarguerRawOutput'],
};

/**
 * @param {object} stageState - normalized (stages.js normalizeStageState)
 * @returns {{ ok: false, reason: string } | { ok: true, replacesArticle: boolean, includesRebuttals: boolean,
 *   stages: string[], note: string|null, published: boolean }}
 *   `stages`: the workbench stages whose output is published (and whose debug data goes with it).
 *   `published`: this exact output is already live.
 */
export function publishPlan(stageState) {
  const output = (key) => stageState?.stages?.[key]?.output ?? null;
  const tabloid = output('tabloid');
  const counterarguer = output('counterarguer');
  const replacesArticle = Boolean(tabloid);
  const includesRebuttals = Boolean(
    counterarguer &&
      (replacesArticle
        ? counterarguer.inputFrom === 'run' && !isStageOutputStale('counterarguer', stageState)
        : counterarguer.inputFrom === 'original')
  );
  if (!replacesArticle && !includesRebuttals) {
    return { ok: false, reason: 'Run the Tabloid Generator (or the Counterarguer) first: there is nothing new to publish yet.' };
  }

  // The stages the published output was made from, walking back while each came from this workbench.
  const stages = [];
  for (let key = replacesArticle ? 'tabloid' : 'counterarguer'; key; ) {
    stages.unshift(key);
    const stage = workbenchStage(key);
    if (isStageOutputStale(key, stageState)) {
      const upstream = workbenchStage(stage.upstream);
      return { ok: false, reason: `The ${stage.name} output was made from an earlier ${upstream.name} output: run it again first.` };
    }
    key = stage.upstream && output(key).inputFrom === 'run' ? stage.upstream : null;
  }
  if (replacesArticle && includesRebuttals) stages.push('counterarguer');

  const seqs = Object.fromEntries(stages.map((key) => [key, output(key).seq]));
  const last = stageState?.published?.seqs;
  const published = Boolean(last) && JSON.stringify(last) === JSON.stringify(seqs);

  let note = null;
  if (replacesArticle && !includesRebuttals) {
    note = counterarguer
      ? 'Its rebuttals were written for an earlier article, so it goes out without any: run the Counterarguer again to include them.'
      : 'It goes out without rebuttals: run the Counterarguer on it to include them.';
  }
  return { ok: true, replacesArticle, includesRebuttals, stages, seqs, note, published };
}

/**
 * The article's debug data once published: its own, with every published stage's fields (and run
 * stats) from the workbench. A replaced article keeps no rebuttal data unless new rebuttals go
 * with it.
 */
export function publishedDebugData({ sourceDebugData, resultData, plan, slug }) {
  const debugData = { ...(sourceDebugData ?? {}), ...(slug ? { slug } : {}) };
  if (plan.replacesArticle && !plan.includesRebuttals) {
    for (const field of STAGE_FIELDS.counterarguer) debugData[field] = null;
  }
  for (const key of plan.stages) {
    for (const field of STAGE_FIELDS[key]) debugData[field] = resultData?.[field] ?? null;
  }
  const numbers = new Set(plan.stages.map((key) => workbenchStage(key).number));
  // The citations stage stands for stages 2–4 in the workbench's stats.
  const fromWorkbench = (resultData?.runStats?.stages ?? []).filter((row) => numbers.has(row.stage));
  const replacedNumbers = new Set(
    WORKBENCH_STAGES.filter((stage) => plan.stages.includes(stage.key)).flatMap((stage) => (stage.key === 'citations' ? [2, 3, 4] : [stage.number]))
  );
  const kept = (debugData.runStats?.stages ?? []).filter((row) => !replacedNumbers.has(row.stage));
  debugData.runStats = { ...(debugData.runStats ?? {}), stages: [...kept, ...fromWorkbench].sort((a, b) => a.stage - b.stage) };
  return debugData;
}
