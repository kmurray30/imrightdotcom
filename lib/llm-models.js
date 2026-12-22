/**
 * Which model each part of the site uses. Each can be overridden by an environment
 * variable (handy for trying a model on Railway without a deploy of new code).
 * Model ids are as lib/llm-providers.js reads them: `provider:model`, or a bare xAI id.
 *
 * When a call fails or the model refuses (some topics trip one model's filters and not
 * another's), lib/grok.js tries the FALLBACKS in order.
 */
import { apiKeyFor } from './llm-providers.js';

const GROK_FAST = 'grok-4-1-fast-non-reasoning';
const DEEPSEEK_FLASH = 'deepinfra:deepseek-ai/DeepSeek-V4.1-Flash-1214';
const GLM_FLASH = 'deepinfra:zai-org/GLM-5.3-Flash';
// The same DeepSeek on Venice: on seven real claims it matched DeepInfra's writing at
// about half the cost (~0.2¢ an article) and twice the speed. The first fallback.
const DEEPSEEK_UNRESTRICTED = 'venice:deepseek-v4-1-flash-1214-unrestricted';
// Venice's uncensored DeepSeek: writing as good or a little punchier; about 0.43¢ an
// article and ~2x slower than DEEPSEEK_UNRESTRICTED.
const DEEPSEEK_UNCENSORED = 'venice:deepseek-v4-1-flash-uncensored';
// The default (Kyle's pick): the standard DeepSeek V4.1 Flash 1214 on Venice.
const DEEPSEEK_1214 = 'venice:deepseek-v4-1-flash-1214';

function fromEnv(name, fallback) {
  const value = process.env[name]?.trim();
  return value || fallback;
}

/** The article pipeline's stages (conspirator, tabloid writer, RealityCheck alerts). */
export function defaultModel() {
  return fromEnv('LLM_MODEL', DEEPSEEK_1214);
}

/** The headline writer. */
export function headlineModel() {
  return fromEnv('LLM_HEADLINE_MODEL', DEEPSEEK_1214);
}

/** Tried in order when a model fails or refuses. Comma-separated in LLM_FALLBACK_MODELS. */
export function fallbackModels() {
  return fromEnv('LLM_FALLBACK_MODELS', `${DEEPSEEK_UNRESTRICTED},${DEEPSEEK_FLASH},${GLM_FLASH},${GROK_FAST}`)
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean);
}

/** True when the default model (or one of its fallbacks) has a key, i.e. articles can be written. */
export function canCallLlm() {
  return [defaultModel(), ...fallbackModels()].some((id) => {
    try {
      return Boolean(apiKeyFor(id));
    } catch {
      return false;
    }
  });
}

export const KNOWN_MODELS = { GROK_FAST, DEEPSEEK_FLASH, GLM_FLASH, DEEPSEEK_UNRESTRICTED, DEEPSEEK_UNCENSORED, DEEPSEEK_1214 };
