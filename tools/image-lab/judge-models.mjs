// Vision models the image judge could use, with how each is called. Prices per million tokens.
export const JUDGES = {
  'grok-4-1-fast': { url: 'https://api.x.ai/v1/chat/completions', key: () => process.env.XAI_API_KEY, model: 'grok-4-1-fast-non-reasoning', in: 0.2, out: 0.5 },
  'venice qwen-4-35b-a3b': { url: 'https://api.venice.ai/api/v1/chat/completions', key: () => 'proxy-injected', model: 'qwen-4-35b-a3b', in: 0.04, out: 0.3, body: { venice_parameters: { include_venice_system_prompt: false }, reasoning_effort: 'none' } },
  'venice mistral-5-flash': { url: 'https://api.venice.ai/api/v1/chat/completions', key: () => 'proxy-injected', model: 'mistral-5-flash', in: 0.084, out: 0.24, body: { venice_parameters: { include_venice_system_prompt: false } } },
  'deepinfra llama-4-scout': { url: 'https://api.deepinfra.com/v1/openai/chat/completions', key: () => 'proxy-injected', model: 'meta-llama/Llama-4-Scout-17B-16E-Instruct', in: 0.1, out: 0.3 },
  'venice mistral-5-nano': { url: 'https://api.venice.ai/api/v1/chat/completions', key: () => 'proxy-injected', model: 'mistral-5-nano', in: 0.042, out: 0.12, body: { venice_parameters: { include_venice_system_prompt: false } } },
  'venice gpt-6-luna': { url: 'https://api.venice.ai/api/v1/chat/completions', key: () => 'proxy-injected', model: 'openai-gpt-6-luna', in: 0.1, out: 0.5, body: { venice_parameters: { include_venice_system_prompt: false }, reasoning_effort: 'none' } },
  'venice haiku-5-5': { url: 'https://api.venice.ai/api/v1/chat/completions', key: () => 'proxy-injected', model: 'claude-haiku-5-5', in: 0.1, out: 0.5, body: { venice_parameters: { include_venice_system_prompt: false }, reasoning_effort: 'none' } },
  'deepinfra deepseek-v4.1-flash': { url: 'https://api.deepinfra.com/v1/openai/chat/completions', key: () => 'proxy-injected', model: 'deepseek-ai/DeepSeek-V4.1-Flash-1214', in: 0.2, out: 0.6, body: { reasoning_effort: 'none' }, schema: true },
  'deepinfra qwen4-35b': { url: 'https://api.deepinfra.com/v1/openai/chat/completions', key: () => 'proxy-injected', model: 'Qwen/Qwen4-35B-A3B', in: 0.06, out: 0.36, body: { reasoning_effort: 'none' }, schema: true },
  'openai gpt-6-luna': { url: 'https://api.openai.com/v1/chat/completions', key: () => process.env.OPENAI_API_KEY, model: 'gpt-6-luna', in: 0.1, out: 0.5, body: { reasoning_effort: 'none' }, maxTokensKey: 'max_completion_tokens', schema: true },
};
// Tried in run7 and dropped for speed: deepinfra Qwen3-VL-30B (19 s) and gemma-3-27b (13 s), venice gemma-4-31b (31 s).
