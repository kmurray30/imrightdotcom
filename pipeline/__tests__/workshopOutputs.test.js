import { describe, test } from 'node:test';
import assert from 'node:assert';
import { stageOutputs } from '../workshop/outputs.js';

const debugData = {
  conspiracy: {
    search_queries: ['sugar addiction', 'sucrose dopamine'],
    angles: [{ argument: 'Sugar lights up the same reward circuits', search_queries: ['sugar dopamine'] }],
  },
  extracted: {
    'sugar addiction': [{ title: 'Sugar addiction', link: 'https://example.org/a', content: '...' }],
    'sucrose dopamine': [
      { title: 'Dopamine', link: 'https://example.org/b' },
      { title: 'Reward system', link: 'https://example.org/c' },
    ],
  },
  tabloidRawOutput:
    '```json\n' +
    JSON.stringify({
      chain_of_thought: { problem: 'Everyone eats sugar.', thesis: 'Sugar is a drug.', claims: [] },
      article: {
        headline: 'Your Sugar Bowl Is Hiding Something',
        intro: 'Scientists [quietly admit](3) it.',
        sections: [{ heading: 'The Brain Scans', paragraphs: ['Sugar [hits the same circuits](1).', { text: 'Second.' }] }],
        conclusion: ['Case closed.'],
      },
    }) +
    '\n```',
  counterarguerRawOutput:
    '--- Section 0: The Brain Scans ---\n{"threat":"Dopamine is not addiction","type":"False Cause","severity":"High","blurb":"Pleasure is not addiction.","analysis":"Lots of things release dopamine."}\n\n' +
    '--- Section 1: The Cover-Up ---\nERROR: timeout',
};

describe('workshop stage outputs', () => {
  const outputs = stageOutputs(debugData);

  test('conspirator angles and consolidated queries', () => {
    assert.deepStrictEqual(outputs.conspirator, {
      angles: [{ argument: 'Sugar lights up the same reward circuits', searchQueries: ['sugar dopamine'] }],
      searchQueries: ['sugar addiction', 'sucrose dopamine'],
    });
  });

  test('citations grouped by query', () => {
    assert.strictEqual(outputs.citations.total, 3);
    assert.deepStrictEqual(outputs.citations.byQuery[1], {
      query: 'sucrose dopamine',
      citations: [
        { title: 'Dopamine', link: 'https://example.org/b' },
        { title: 'Reward system', link: 'https://example.org/c' },
      ],
    });
  });

  test('tabloid article as plain text, citation links reduced to their phrase', () => {
    assert.deepStrictEqual(outputs.tabloid, {
      problem: 'Everyone eats sugar.',
      thesis: 'Sugar is a drug.',
      headline: 'Your Sugar Bowl Is Hiding Something',
      intro: ['Scientists quietly admit it.'],
      sections: [{ heading: 'The Brain Scans', paragraphs: ['Sugar hits the same circuits.', 'Second.'] }],
      conclusion: ['Case closed.'],
    });
  });

  test('counterarguments per section, failures kept as errors', () => {
    assert.deepStrictEqual(outputs.counterarguer.sections, [
      {
        heading: 'The Brain Scans',
        threat: 'Dopamine is not addiction',
        type: 'False Cause',
        severity: 'high',
        blurb: 'Pleasure is not addiction.',
        analysis: 'Lots of things release dopamine.',
      },
      { heading: 'The Cover-Up', threat: '', type: '', severity: '', blurb: '', analysis: '', error: 'timeout' },
    ]);
  });

  test('text the model wrote as a list or an object comes back as text', () => {
    const odd = stageOutputs({
      counterarguerRawOutput:
        '--- Section 0: A ---\n{"blurb":["Nope."],"analysis":["First paragraph.","Second paragraph."]}\n\n' +
        '--- Section 1: B ---\n{"blurb":"Ha.","analysis":{"P1":"One.","P2":"Two."}}',
      tabloidRawOutput: JSON.stringify({ article: { headline: ['Two', 'parts'], sections: [{ heading: { text: 'H' }, paragraphs: 'p' }] } }),
    });
    assert.deepStrictEqual(odd.counterarguer.sections, [
      { heading: 'A', threat: '', type: '', severity: '', blurb: 'Nope.', analysis: 'First paragraph.\n\nSecond paragraph.' },
      { heading: 'B', threat: '', type: '', severity: '', blurb: 'Ha.', analysis: 'One.\n\nTwo.' },
    ]);
    assert.strictEqual(odd.tabloid.headline, 'Two\n\nparts');
    assert.deepStrictEqual(odd.tabloid.sections, [{ heading: 'H', paragraphs: ['p'] }]);
  });

  test('missing stages come back as null', () => {
    assert.strictEqual(stageOutputs(null), null);
    assert.deepStrictEqual(stageOutputs({}), { conspirator: null, citations: null, tabloid: null, counterarguer: null });
  });
});
