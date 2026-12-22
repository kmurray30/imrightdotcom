/**
 * Which API serves a model. Every provider here speaks the OpenAI chat-completions
 * dialect, so lib/grok.js sends the same request to all of them; only the URL, the key
 * and a few quirks differ.
 *
 * A model id names its provider with a prefix: `deepinfra:deepseek-ai/DeepSeek-V4.1-Flash-1214`,
 * `venice:deepseek-v4-1-flash-1214-unrestricted`. An id with no prefix is xAI's (every
 * model the site used before there were other providers).
 */

export const PROVIDERS = {
  xai: {
    url: 'https://api.x.ai/v1/chat/completions',
    keyEnv: 'XAI_API_KEY',
    // xAI reports a thinking model's hidden reasoning apart from completion_tokens.
    reasoningInCompletion: false,
  },
  venice: {
    url: 'https://api.venice.ai/api/v1/chat/completions',
    keyEnv: 'VENICE_API_KEY',
    reasoningInCompletion: true,
    // Venice adds a system prompt of its own (~950 tokens, billed) unless told not to;
    // its DeepSeek and GLM think first unless told not to.
    body: { venice_parameters: { include_venice_system_prompt: false }, reasoning_effort: 'none' },
  },
  deepinfra: {
    url: 'https://api.deepinfra.com/v1/openai/chat/completions',
    keyEnv: 'DEEPINFRA_API_KEY',
    reasoningInCompletion: true,
    // DeepSeek and GLM think before answering unless told not to: slower and billed.
    body: { reasoning_effort: 'none' },
  },
};

/** { providerId, provider, apiModel } for a model id. Unknown prefixes are an error. */
export function resolveModel(modelId) {
  const id = String(modelId ?? '');
  const colon = id.indexOf(':');
  if (colon > 0) {
    const providerId = id.slice(0, colon);
    const provider = PROVIDERS[providerId];
    if (!provider) throw new Error(`Unknown model provider "${providerId}" in model "${id}"`);
    return { providerId, provider, apiModel: id.slice(colon + 1) };
  }
  return { providerId: 'xai', provider: PROVIDERS.xai, apiModel: id };
}

/** The API key for a model's provider, or '' if it isn't set. */
export function apiKeyFor(modelId) {
  const { provider } = resolveModel(modelId);
  return process.env[provider.keyEnv]?.trim() ?? '';
}
