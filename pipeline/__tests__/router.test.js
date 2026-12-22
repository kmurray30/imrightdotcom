import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickRoute, writeReply, triageClaim } from '../router/index.js';
import { cleanTestimony, testimonyLines } from '../../lib/testimony.js';

const asking = (label, p) => async () => ({ answers: { route: { choice: label, probabilities: { [label]: p } } } });

test('a sure route is taken; an unsure one, or build, writes the article', async () => {
  assert.deepEqual(await pickRoute('my friend Derek is a huge simp', { ask: asking('personal', 0.97) }), { route: 'personal', p: 0.97 });
  assert.equal((await pickRoute('x', { ask: asking('plain_truth', 0.4) })).route, 'build');
  assert.equal((await pickRoute('x', { ask: asking('build', 0.99) })).route, 'build');
  assert.equal((await pickRoute('x', { ask: asking('made_up', 0.99) })).route, 'build');
});

test('personal replies need questions; no-stance replies need stances', async () => {
  const call = (parsed) => async () => ({ parsed });
  const personal = await writeReply('x', 'personal', { call: call({ reply: 'Who is Derek?', questions: ['What did he do?', '', 'More?', 'Extra?'] }) });
  assert.deepEqual(personal, { reply: 'Who is Derek?', questions: ['What did he do?', 'More?'] });
  await assert.rejects(writeReply('x', 'personal', { call: call({ reply: 'Hm', questions: [] }) }));
  const stances = await writeReply('x', 'no_stance', { call: call({ reply: 'Pick one', stances: ['A', 'B'] }) });
  assert.deepEqual(stances.stances, ['A', 'B']);
});

test('any failure in triage builds the article', async () => {
  const result = await triageClaim('x', {
    pickRoute: async () => ({ route: 'personal' }),
    writeReply: async () => {
      throw new Error('model down');
    },
  });
  assert.deepEqual(result, { route: 'build' });
});

test('testimony is cleaned and capped', () => {
  const cleaned = cleanTestimony([{ question: 'What did he do?', answer: ' Drove 4 hours to build IKEA furniture ' }, { question: 'x', answer: '' }, 'junk']);
  assert.deepEqual(cleaned, [{ question: 'What did he do?', answer: 'Drove 4 hours to build IKEA furniture' }]);
  assert.match(testimonyLines(cleaned), /IKEA/);
  assert.equal(testimonyLines(null), '');
});
