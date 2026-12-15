import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stageInputSource, isStageOutputStale, normalizeStageState } from '../workshop/stages.js';

const output = (seq, inputFrom, inputSeq = 0) => ({ output: { seq, inputFrom, inputSeq } });

test('a stage runs on the workbench\'s upstream output, else the original\'s, else nothing', () => {
  const original = { conspiracy: { angles: [] } };
  assert.equal(stageInputSource('conspirator', {}, null), 'claim');
  assert.equal(stageInputSource('citations', { stages: {} }, original), 'original');
  assert.equal(stageInputSource('citations', { stages: { conspirator: output(1, 'claim') } }, original), 'run');
  assert.equal(stageInputSource('tabloid', { stages: {} }, original), null);
  assert.equal(stageInputSource('tabloid', { stages: {} }, null), null);
});

test('an output goes stale when the upstream output it was made from is replaced', () => {
  const fresh = { stages: { conspirator: output(1, 'claim'), citations: output(2, 'run', 1) } };
  assert.equal(isStageOutputStale('citations', fresh), false);
  const rerun = { stages: { conspirator: output(3, 'claim'), citations: output(2, 'run', 1) } };
  assert.equal(isStageOutputStale('citations', rerun), true);
});

test('an output made from the original goes stale once the workbench has its own upstream output', () => {
  assert.equal(isStageOutputStale('tabloid', { stages: { tabloid: output(1, 'original') } }), false);
  assert.equal(isStageOutputStale('tabloid', { stages: { citations: output(2, 'original'), tabloid: output(1, 'original') } }), true);
  assert.equal(isStageOutputStale('conspirator', { stages: { conspirator: output(1, 'claim') } }), false);
});

test('a run from before the workbench gets stage state for the stages it ran', () => {
  const run = {
    startStage: 5,
    stageConfig: { 5: { provider: 'xai', model: 'm5', systemPrompt: 'p5' }, 7: { provider: 'xai', model: 'm7', systemPrompt: 'p7' } },
    stageState: {},
    resultData: {
      conspiracy: { angles: [] },
      extracted: {},
      tabloidRawInput: { messages: [{ role: 'system', content: 'used 5' }] },
      tabloidRawOutput: '{}',
      counterarguerRawOutput: '--- Section 0: h ---\n{}',
    },
  };
  const state = normalizeStageState(run);
  assert.deepEqual(Object.keys(state.stages), ['tabloid', 'counterarguer']);
  assert.equal(state.stages.tabloid.output.inputFrom, 'original');
  assert.equal(state.stages.tabloid.output.systemPrompt, 'used 5');
  assert.equal(state.stages.counterarguer.output.inputFrom, 'run');
  assert.equal(state.stages.counterarguer.output.systemPrompt, 'p7');
  assert.equal(isStageOutputStale('counterarguer', state), false);
});

test('a workbench\'s own stage state is kept as it is', () => {
  const stageState = { seq: 1, stages: { conspirator: output(1, 'claim') } };
  assert.equal(normalizeStageState({ stageState, resultData: {}, startStage: null }), stageState);
  assert.deepEqual(normalizeStageState({ stageState: {}, resultData: null, startStage: null }), { seq: 0, stages: {} });
});
