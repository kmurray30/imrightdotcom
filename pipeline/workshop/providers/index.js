/**
 * The providers and models the Workshop offers: the ones the site can call (lib/llm-providers.js),
 * the site's own models first.
 */
import { PROVIDERS, resolveModel } from '../../../lib/llm-providers.js';
import { defaultModel, headlineModel, fallbackModels } from '../../../lib/llm-models.js';

const LABELS = { deepinfra: 'DeepInfra (DeepSeek, GLM)', xai: 'xAI (Grok)' };

export function listProviders() {
  return Object.entries(LABELS).map(([id, label]) => ({ id, label }));
}

/** What a stage starts on: the model the articles are written with. */
export function defaultProvider() {
  const { providerId } = resolveModel(defaultModel());
  return LABELS[providerId] ? providerId : 'xai';
}

/** The models the site itself uses from this provider. */
export function siteModels(providerId) {
  return [...new Set([defaultModel(), headlineModel(), ...fallbackModels()])].filter((id) => resolveModel(id).providerId === providerId);
}

/** The model id as lib/llm-providers.js reads it: a name typed by hand gets its provider's prefix. */
export function fullModelId(providerId, model) {
  if (!LABELS[providerId] || !PROVIDERS[providerId]) throw new Error(`Unknown provider: ${providerId}`);
  const name = String(model).trim();
  return providerId === 'xai' || name.startsWith(`${providerId}:`) ? name : `${providerId}:${name}`;
}
