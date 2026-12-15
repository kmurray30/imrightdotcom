import { describe, test } from 'node:test';
import assert from 'node:assert';
import { parsePartialJson } from '../partial-json.js';

describe('parsePartialJson', () => {
  test('nothing yet', () => {
    assert.strictEqual(parsePartialJson(''), undefined);
    assert.strictEqual(parsePartialJson('```json\n'), undefined);
  });

  test('keeps the string being written', () => {
    assert.deepStrictEqual(parsePartialJson('```json\n{"headline": "Birds Ar'), { headline: 'Birds Ar' });
  });

  test('drops a key that has no value yet', () => {
    assert.deepStrictEqual(parsePartialJson('{"a": "x", "intr'), { a: 'x' });
    assert.deepStrictEqual(parsePartialJson('{"a": "x", "b":'), { a: 'x' });
    assert.deepStrictEqual(parsePartialJson('{"a": "x", "b": tr'), { a: 'x' });
  });

  test('closes nested arrays and objects in order', () => {
    assert.deepStrictEqual(parsePartialJson('{"sections": [{"heading": "A", "paragraphs": ["one", "tw'), {
      sections: [{ heading: 'A', paragraphs: ['one', 'tw'] }],
    });
    assert.deepStrictEqual(parsePartialJson('{"sections": [{"heading": "A"}, {'), { sections: [{ heading: 'A' }, {}] });
  });

  test('a half-written escape is left out', () => {
    assert.deepStrictEqual(parsePartialJson('{"a": "say \\'), { a: 'say ' });
    assert.deepStrictEqual(parsePartialJson('{"a": "x\\u00'), { a: 'x' });
  });

  test('a complete value ignores what follows it', () => {
    assert.deepStrictEqual(parsePartialJson('{"a": [1, 2]}\n```'), { a: [1, 2] });
  });
});
