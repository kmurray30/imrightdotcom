import { test } from 'node:test';
import assert from 'node:assert/strict';
import { defaultProvider, fullModelId, listProviders, siteModels } from '../workshop/providers/index.js';

test("the Workshop offers the site's own models, and reads a typed name with its provider", () => {
  assert.ok(listProviders().some(({ id }) => id === defaultProvider()));
  assert.ok(siteModels('deepinfra').every((id) => id.startsWith('deepinfra:')));
  assert.ok(siteModels('deepinfra').length > 0);
  assert.equal(fullModelId('deepinfra', 'org/model'), 'deepinfra:org/model');
  assert.equal(fullModelId('deepinfra', 'deepinfra:org/model'), 'deepinfra:org/model');
  assert.equal(fullModelId('xai', 'grok-9'), 'grok-9');
  assert.throws(() => fullModelId('nope', 'x'));
});
