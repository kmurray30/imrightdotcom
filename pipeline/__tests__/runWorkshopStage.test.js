/**
 * Runs Workshop workbench stages (pipeline/workshop/run-workshop.js) with the LLM and the database
 * faked, to check that each stage takes its input from the stage before: the workbench's own output
 * once it exists, the source article's until then.
 *
 * Needs `--experimental-test-module-mocks` (see package.json's test:unit).
 */

import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { addTokenUsage } from '../../lib/interaction-context.js';

const calls = [];

// Holds a streaming call open mid-response until the test lets it finish.
const streamGate = (() => {
  let arrive;
  let release;
  const arrived = new Promise((resolve) => (arrive = resolve));
  const released = new Promise((resolve) => (release = resolve));
  return {
    reached: () => (arrive(), released),
    arrived,
    release: () => release(),
  };
})();
const realGrok = await import('../../lib/grok.js');
mock.module(import.meta.resolve('../../lib/grok.js'), {
  namedExports: {
    ...realGrok,
    callGrokJson: async (messages, options = {}) => {
      calls.push({ callerName: options.callerName, model: options.model, messages });
      if (options.model === 'broken-model') throw new Error('model not found');
      if (options.model === 'streaming-model') {
        options.onText?.('{"chain_of_thought": {"thesis": "Birds are drones."}, "article": {"headline": "Your Bird Feeder Is a Charging Do');
        await streamGate.reached();
      }
      addTokenUsage(1000, 200);
      const parsed = options.callerName.startsWith('counterarguer/')
        ? { blurb: 'Nope.', analysis: 'Not how that works.' }
        : { article: { headline: 'Workbench Headline', intro: 'i', sections: [{ heading: 'Workbench Section', paragraphs: ['See [this](1).'] }], conclusion: 'c' } };
      return { parsed, rawContent: JSON.stringify(parsed) };
    },
  },
});

// One in-memory workbench row instead of Postgres.
const row = { id: 'run-1', claimText: 'birds are drones', sourceArticleId: 'article-1', startStage: null, stageConfig: {}, resultData: null, stageState: {} };
mock.module(import.meta.resolve('../../server/data/workshop.js'), {
  namedExports: {
    getRun: async () => structuredClone(row),
    finishStageRun: async (id, { resultData, stageState }) => Object.assign(row, { status: 'done', resultData, stageState }),
    failStageRun: async (id, key, message) => {
      row.status = 'error';
      row.stageState.stages[key] = { ...row.stageState.stages[key], status: 'error', error: message };
    },
    rememberKnownModel: async () => {},
  },
});

const { runWorkshopStage, workshopLiveOutput } = await import('../workshop/run-workshop.js');
const { isStageOutputStale } = await import('../workshop/stages.js');

const sourceDebugData = {
  extracted: { 'bird surveillance': [{ link: 'https://example.com/a', title: 'Drones', content: 'Drones fly.' }] },
  tabloidRawOutput: JSON.stringify({ article: { headline: 'Original', sections: [{ heading: 'Original Section', paragraphs: ['p'] }] } }),
};
const llm = (systemPrompt, model = 'grok-test') => ({ provider: 'xai', model, systemPrompt });

test('a stage with no workbench input yet runs on the original article\'s output', async () => {
  await runWorkshopStage('run-1', 'tabloid', { sourceDebugData, config: llm('PROMPT A') });
  const tabloid = row.stageState.stages.tabloid;
  assert.equal(tabloid.status, 'done');
  assert.deepEqual([tabloid.output.seq, tabloid.output.inputFrom, tabloid.output.systemPrompt], [1, 'original', 'PROMPT A']);
  assert.equal(calls.at(-1).messages[0].content, 'PROMPT A');
  assert.match(calls.at(-1).messages[1].content, /Drones fly\./);
  assert.match(row.resultData.tabloidRawOutput, /Workbench Headline/);
  assert.equal(tabloid.output.inputTokens, 1000);
});

test("the next stage runs on the workbench's output, not the original's", async () => {
  await runWorkshopStage('run-1', 'counterarguer', { sourceDebugData, config: llm('BUNKY') });
  const counterarguer = row.stageState.stages.counterarguer;
  assert.deepEqual([counterarguer.output.seq, counterarguer.output.inputFrom, counterarguer.output.inputSeq], [2, 'run', 1]);
  assert.match(calls.at(-1).messages[1].content, /Workbench Section/);
  assert.doesNotMatch(calls.at(-1).messages[1].content, /Original Section/);
  assert.equal(isStageOutputStale('counterarguer', row.stageState), false);
});

test('running a stage again makes the output made from it stale', async () => {
  await runWorkshopStage('run-1', 'tabloid', { sourceDebugData, config: llm('PROMPT B') });
  assert.equal(row.stageState.stages.tabloid.output.seq, 3);
  assert.equal(isStageOutputStale('counterarguer', row.stageState), true);
});

test('a failed stage keeps its earlier output and says why', async () => {
  await runWorkshopStage('run-1', 'tabloid', { sourceDebugData, config: llm('PROMPT C', 'broken-model') });
  const tabloid = row.stageState.stages.tabloid;
  assert.equal(tabloid.status, 'error');
  assert.match(tabloid.error, /model not found/);
  assert.equal(tabloid.output.seq, 3);
  assert.equal(tabloid.output.systemPrompt, 'PROMPT B');
});

test('while a stage runs, what it has written so far is shown in its output shape', async () => {
  assert.equal(workshopLiveOutput('run-1'), null);
  const running = runWorkshopStage('run-1', 'tabloid', { sourceDebugData, config: llm('PROMPT D', 'streaming-model') });
  await streamGate.arrived;
  const live = workshopLiveOutput('run-1');
  assert.equal(live.stage, 'tabloid');
  assert.equal(live.output.thesis, 'Birds are drones.');
  assert.equal(live.output.headline, 'Your Bird Feeder Is a Charging Do');
  assert.deepEqual(live.output.sections, []);
  streamGate.release();
  await running;
  assert.equal(workshopLiveOutput('run-1'), null);
  assert.equal(row.stageState.stages.tabloid.status, 'done');
});
