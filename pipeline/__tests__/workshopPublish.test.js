import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { publishPlan, publishedDebugData } from '../workshop/publish.js';

const done = (seq, inputFrom, inputSeq = 0) => ({ status: 'done', output: { seq, inputFrom, inputSeq } });

describe('publishPlan', () => {
  test('nothing of its own to publish', () => {
    assert.equal(publishPlan({ stages: {} }).ok, false);
    assert.equal(publishPlan({ stages: { conspirator: done(1, 'claim') } }).ok, false);
  });

  test("the workbench's article, made from the original's citations, without rebuttals", () => {
    const plan = publishPlan({ seq: 1, stages: { tabloid: done(1, 'original') } });
    assert.deepEqual([plan.ok, plan.replacesArticle, plan.includesRebuttals, plan.stages], [true, true, false, ['tabloid']]);
    assert.match(plan.note, /without rebuttals/);
  });

  test('a whole chain from this workbench, rebuttals included', () => {
    const plan = publishPlan({
      seq: 4,
      stages: { conspirator: done(1, 'claim'), citations: done(2, 'run', 1), tabloid: done(3, 'run', 2), counterarguer: done(4, 'run', 3) },
    });
    assert.deepEqual(plan.stages, ['conspirator', 'citations', 'tabloid', 'counterarguer']);
    assert.deepEqual(plan.seqs, { conspirator: 1, citations: 2, tabloid: 3, counterarguer: 4 });
    assert.equal(plan.includesRebuttals, true);
    assert.equal(plan.note, null);
  });

  test('rebuttals written for an earlier article are left out', () => {
    const plan = publishPlan({ seq: 3, stages: { tabloid: done(3, 'original'), counterarguer: done(2, 'run', 1) } });
    assert.equal(plan.includesRebuttals, false);
    assert.match(plan.note, /earlier article/);
  });

  test('only rebuttals, written for the original article', () => {
    const plan = publishPlan({ seq: 1, stages: { counterarguer: done(1, 'original') } });
    assert.deepEqual([plan.ok, plan.replacesArticle, plan.includesRebuttals, plan.stages], [true, false, true, ['counterarguer']]);
  });

  test('an article made from replaced citations has to be run again first', () => {
    const plan = publishPlan({ seq: 3, stages: { citations: done(3, 'original'), tabloid: done(2, 'run', 1) } });
    assert.equal(plan.ok, false);
    assert.match(plan.reason, /Tabloid generator output was made from an earlier Citations output/);
  });

  test('already published', () => {
    const stageState = { seq: 1, stages: { tabloid: done(1, 'original') }, published: { at: 'x', seqs: { tabloid: 1 } } };
    assert.equal(publishPlan(stageState).published, true);
    stageState.stages.tabloid = done(2, 'original');
    assert.equal(publishPlan(stageState).published, false);
  });
});

describe('publishedDebugData', () => {
  const source = {
    slug: 'old',
    conspiracy: 'old conspiracy',
    extracted: 'old extracted',
    tabloidRawOutput: 'old article',
    counterarguerRawOutput: 'old rebuttals',
    runStats: { stages: [{ stage: 1 }, { stage: 2 }, { stage: 3 }, { stage: 4 }, { stage: 5, model: 'old' }, { stage: 6 }, { stage: 7 }] },
  };
  const resultData = {
    extracted: 'new extracted',
    tabloidRawOutput: 'new article',
    tabloidCitations: [],
    runStats: { stages: [{ stage: 2, model: null }, { stage: 5, model: 'new' }] },
  };

  test("replaces the published stages' data and drops rebuttals that no longer fit", () => {
    const plan = { replacesArticle: true, includesRebuttals: false, stages: ['citations', 'tabloid'] };
    const debug = publishedDebugData({ sourceDebugData: source, resultData, plan, slug: 'new' });
    assert.equal(debug.slug, 'new');
    assert.equal(debug.conspiracy, 'old conspiracy');
    assert.equal(debug.extracted, 'new extracted');
    assert.equal(debug.tabloidRawOutput, 'new article');
    assert.equal(debug.counterarguerRawOutput, null);
    assert.deepEqual(debug.runStats.stages.map((row) => row.stage), [1, 2, 5, 6, 7]);
    assert.equal(debug.runStats.stages.find((row) => row.stage === 5).model, 'new');
  });
});
