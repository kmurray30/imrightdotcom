/**
 * Shared LLM client for Node modules (named for Grok, the first provider; it now
 * sends each model to its own provider: see lib/llm-providers.js and lib/llm-models.js).
 * Keys come from the environment: XAI_API_KEY, DEEPINFRA_API_KEY, VENICE_API_KEY.
 * When a call fails or the model refuses, the fallback models are tried in order.
 * Tracks token usage across calls; use getTokenUsage/resetTokenUsage.
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { parseJsonFromLlmResponse } from './parse-json.js';
import { HttpStatusError, classifyTransportError, isRetryableTransportStatus } from './external-api.js';
import { recordLlmCallMetric, recordLlmTokensMetric, recordRetryMetric } from './observability.js';
import { getContext, addTokenUsage, recordLlmCallAttempt, markLlmRetry, addTraceEvent } from './interaction-context.js';
import { resolveModel, apiKeyFor } from './llm-providers.js';
import { defaultModel, fallbackModels } from './llm-models.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const PRICING_FALLBACK_MODEL = 'grok-4-1-fast-non-reasoning';
const MAX_JSON_RETRIES = 3;
const MAX_TRANSPORT_RETRIES = 1;

/** A reply that is the model declining rather than answering. */
const REFUSAL_TEXT =
  /^\s*(?:I(?:'|’)m sorry|I'm not able|I am not able|I can(?:'|’)?t|I cannot|I won(?:'|’)t|I will not|Sorry,? (?:but )?I|As an AI)\b/i;

export function looksLikeRefusal(text) {
  return typeof text === 'string' && REFUSAL_TEXT.test(text.slice(0, 200));
}

/** The models to try, in order: the one asked for, then the fallbacks (each once). */
function modelChain(options) {
  const first = options.model ?? defaultModel();
  if (options.fallbackModels === false) return [first];
  const rest = options.fallbackModels ?? fallbackModels();
  return [first, ...rest].filter((id, i, all) => all.indexOf(id) === i);
}

/**
 * Call the chat completions API, falling back to the next model when one fails (after
 * its own transport retries) or refuses. Same options as callModel.
 * @returns {Promise<string>}
 */
export async function callGrok(messages, options = {}) {
  const chain = modelChain(options);
  let lastError;
  for (let i = 0; i < chain.length; i++) {
    const model = chain[i];
    if (!options.apiKey && !apiKeyFor(model)) {
      lastError ??= new Error(`No API key for ${model} (${resolveModel(model).provider.keyEnv}).`);
      continue;
    }
    try {
      const content = await callModel(messages, { ...options, model });
      if (options.rejectRefusals !== false && looksLikeRefusal(content) && i < chain.length - 1) {
        throw new Error(`${model} refused: ${content.slice(0, 120)}`);
      }
      return content;
    } catch (error) {
      lastError = error;
      if (options.giveUp?.()) throw error;
      if (i < chain.length - 1) {
        console.warn(`[llm] ${options.callerName ?? 'unknown'}: ${model} failed (${String(error?.message ?? error).slice(0, 160)}); trying ${chain[i + 1]}`);
        recordRetryMetric({ kind: 'llm_fallback', pipelineStep: options.callerName ?? 'unknown', reason: 'model_failed' });
      }
    }
  }
  throw lastError ?? new Error('No model to call.');
}

/**
 * Call one model's chat completions API (no fallback).
 *
 * @param {Array<{ role: string, content: string }>} messages - Chat messages (system, user, etc.)
 * @param {object} [options] - Optional overrides
 * @param {string} [options.model] - Model id (default: lib/llm-models.js's defaultModel())
 * @param {string[]|false} [options.fallbackModels] - Models to try next (callGrok only; false for none)
 * @param {object} [options.response_format] - e.g. { type: 'json_object' }
 * @param {number} [options.temperature] - Sampling temperature
 * @param {string} [options.reasoning_effort] - For models that think first: 'low' or 'high' (ignored where lib/llm-providers.js turns thinking off)
 * @param {string} [options.apiKey] - Override API key (default: the model's provider's key)
 * @param {(textSoFar: string) => void} [options.onText] - Streams the response: called with the
 *   whole text so far each time more arrives (from the start again if the request is retried)
 * @param {() => boolean} [options.giveUp] - Asked after a failure: true means don't try again (no
 *   retry, no other model), because what was streamed so far is already in use
 * @param {(usage: { inputTokens: number, outputTokens: number, costUsd: number }) => void} [options.onUsage]
 *   Called with what the call used, for callers that run beside others and keep their own count
 * @returns {Promise<string>} - The message content from the first choice
 */
async function callModel(messages, options = {}) {
  const model = options.model ?? defaultModel();
  const { providerId: PROVIDER, provider, apiModel } = resolveModel(model);
  const apiKey = options.apiKey ?? apiKeyFor(model);
  if (!apiKey || !apiKey.trim()) {
    throw new Error(`${provider.keyEnv} is required for ${model}. Set it in the environment.`);
  }

  const pipelineStep = options.callerName ?? 'unknown';
  const maxTransportRetries = options.maxTransportRetries ?? MAX_TRANSPORT_RETRIES;
  const body = {
    model: apiModel,
    messages,
    stream: Boolean(options.onText),
    ...(options.onText && { stream_options: { include_usage: true } }),
    ...(options.response_format && { response_format: options.response_format }),
    ...(options.temperature != null && { temperature: options.temperature }),
    ...(options.reasoning_effort && { reasoning_effort: options.reasoning_effort }),
    // Last, so thinking stays off where the provider's settings say so.
    ...provider.body,
  };

  const timeoutMs = options.timeoutMs ?? 60_000;

  async function performRequest() {
    const response = await fetch(provider.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey.trim()}`,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!response.ok) {
      const errorBody = await response.text().catch(() => '');
      const retryAfterHeader = response.headers.get('retry-after');
      throw new HttpStatusError(response.status, `${PROVIDER} API error ${response.status}: ${errorBody}`, {
        retryAfterSeconds: retryAfterHeader ? Number(retryAfterHeader) : undefined,
      });
    }

    return options.onText ? readStream(response, options.onText) : response.json();
  }

  // Retries here are transport-level only (timeout/429/5xx/network) — distinct from
  // callGrokJson's retry, which re-calls callGrok because the model's *output* was
  // unparseable, not because the request failed.
  let data;
  for (let attempt = 1; ; attempt++) {
    const isRetry = attempt > 1;
    const start = performance.now();
    try {
      data = await performRequest();
      const latencyMs = performance.now() - start;
      recordLlmCallAttempt({ success: true, isRetry });
      recordLlmCallMetric({ provider: PROVIDER, model, pipelineStep, status: 'success', latencyMs });
      addTraceEvent('llm_call', { provider: PROVIDER, model, pipelineStep, attempt, status: 'success', latencyMs: Math.round(latencyMs) });
      break;
    } catch (error) {
      const latencyMs = performance.now() - start;
      const status = classifyTransportError(error);
      recordLlmCallAttempt({ success: false, isRetry });
      recordLlmCallMetric({ provider: PROVIDER, model, pipelineStep, status, latencyMs });
      addTraceEvent('llm_call', {
        provider: PROVIDER,
        model,
        pipelineStep,
        attempt,
        status,
        latencyMs: Math.round(latencyMs),
        error: String(error?.message ?? error).slice(0, 200),
      });

      const canRetry = isRetryableTransportStatus(status) && attempt <= maxTransportRetries && !options.giveUp?.();
      if (!canRetry) throw error;

      recordRetryMetric({ kind: 'llm_transport', pipelineStep, reason: status });
      const retryAfterMs = Number.isFinite(error?.retryAfterSeconds)
        ? Math.min(error.retryAfterSeconds * 1000, 5000)
        : 500 * attempt;
      await new Promise((resolve) => setTimeout(resolve, retryAfterMs + Math.random() * 100));
    }
  }

  const message = data.choices?.[0]?.message;
  const content = message?.content;
  const refusal = message?.refusal;

  if (refusal) {
    throw new Error(`${model} refused the request: ${refusal}`);
  }

  if (!content || (typeof content === 'string' && content.trim() === '')) {
    const debug = JSON.stringify(
      { choices: data.choices, usage: data.usage, model: data.model },
      null,
      2
    );
    throw new Error(`No content in ${PROVIDER} API response. Raw response:\n${debug}`);
  }

  const usage = data.usage;
  if (usage) {
    const inputTokens = usage.prompt_tokens ?? 0;
    // Thinking models bill their hidden reasoning as output too. xAI counts it apart
    // from completion_tokens; the others count it inside (adding it again would bill it twice).
    const reasoningTokens = provider.reasoningInCompletion ? 0 : usage.completion_tokens_details?.reasoning_tokens ?? 0;
    const outputTokens = (usage.completion_tokens ?? 0) + reasoningTokens;
    // DeepInfra says what each call cost; the others are priced from our table.
    const totalCost = Number.isFinite(usage.estimated_cost) ? usage.estimated_cost : computeCost({ inputTokens, outputTokens }, model).totalCost;
    addTokenUsage(inputTokens, outputTokens, totalCost);
    options.onUsage?.({ inputTokens, outputTokens, costUsd: totalCost });
    recordLlmTokensMetric({ provider: PROVIDER, model, pipelineStep, inputTokens, outputTokens, cost: totalCost });
  }

  return content;
}

/**
 * Reads a streamed chat completion (server-sent events) into the same shape as a non-streamed
 * response, calling onText with the text so far as it arrives.
 */
async function readStream(response, onText) {
  const decoder = new TextDecoder();
  let buffer = '';
  let content = '';
  let refusal = '';
  let usage = null;
  let finishReason = null;
  const handleLine = (line) => {
    if (!line.startsWith('data:')) return;
    const payload = line.slice(5).trim();
    if (!payload || payload === '[DONE]') return;
    const chunk = JSON.parse(payload);
    if (chunk.usage) usage = chunk.usage;
    const choice = chunk.choices?.[0];
    if (!choice) return;
    if (choice.finish_reason) finishReason = choice.finish_reason;
    if (choice.delta?.refusal) refusal += choice.delta.refusal;
    if (choice.delta?.content) {
      content += choice.delta.content;
      try {
        onText(content);
      } catch {
        // A display callback never breaks the call.
      }
    }
  };
  for await (const bytes of response.body) {
    buffer += decoder.decode(bytes, { stream: true });
    let newline;
    while ((newline = buffer.indexOf('\n')) >= 0) {
      handleLine(buffer.slice(0, newline).trim());
      buffer = buffer.slice(newline + 1);
    }
  }
  handleLine(buffer.trim());
  return {
    choices: [{ message: { content, refusal: refusal || undefined }, finish_reason: finishReason }],
    usage,
  };
}

/**
 * Call Grok and parse the response as JSON, with automatic retries.
 *
 * On parse failure, retries the LLM call up to MAX_JSON_RETRIES times total.
 * Each retry logs a serious error to console.error (these are expensive and
 * indicate the model is misbehaving). The parsed JSON object is returned
 * directly rather than the raw string.
 *
 * @param {Array<{ role: string, content: string }>} messages - Chat messages
 * @param {object} [options] - Same options as callGrok, plus:
 * @param {number} [options.maxRetries] - Max total attempts (default: 3)
 * @param {string} [options.callerName] - Name of calling module for error logs
 * @returns {Promise<{ parsed: any, rawContent: string }>} - Parsed JSON and raw response
 */
export async function callGrokJson(messages, options = {}) {
  const maxRetries = options.maxRetries ?? MAX_JSON_RETRIES;
  const callerName = options.callerName ?? 'unknown';
  // A model that keeps returning something that isn't JSON (a refusal in prose, say)
  // hands over to the next model in the chain for the following attempt.
  let chain = modelChain(options);

  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    const rawContent = await callGrok(messages, { ...options, model: chain[0], fallbackModels: chain.slice(1) });

    try {
      const parsed = parseJsonFromLlmResponse(rawContent);
      return { parsed, rawContent };
    } catch (parseError) {
      const isLastAttempt = attempt >= maxRetries || Boolean(options.giveUp?.());

      console.error(
        `[CRITICAL] ${callerName}: JSON parse failed on attempt ${attempt}/${maxRetries}. ` +
        `Error: ${parseError.message}. ` +
        `Raw response (first 500 chars): ${rawContent.slice(0, 500)}`
      );

      if (isLastAttempt) {
        throw new Error(
          `Failed to parse JSON from the model's response after ${attempt} attempt(s). ` +
          `Last error: ${parseError.message}`
        );
      }

      console.error(
        `[CRITICAL] ${callerName}: Retrying LLM call (attempt ${attempt + 1}/${maxRetries}). ` +
        `This is expensive — the model returned unparseable JSON.`
      );
      markLlmRetry();
      recordRetryMetric({ kind: 'llm_json', pipelineStep: callerName, reason: 'invalid_json' });
      if (chain.length > 1 && (looksLikeRefusal(rawContent) || attempt >= 2)) chain = chain.slice(1);
    }
  }
}

/**
 * Returns accumulated token usage since last reset, for the current interaction
 * (or a shared fallback accumulator when called outside an interaction context).
 * @returns {{ inputTokens: number, outputTokens: number }}
 */
export function getTokenUsage() {
  return { ...getContext().tokenUsage };
}

/**
 * Resets the token usage accumulator for the current interaction. Call at the
 * start of each pipeline run.
 */
export function resetTokenUsage() {
  const store = getContext();
  store.tokenUsage.inputTokens = 0;
  store.tokenUsage.outputTokens = 0;
  store.tokenUsage.costUsd = 0;
}

const pricingByPath = new Map();

/** The pricing file, read once per path (null if it can't be read). */
function loadPricing(pricingPath) {
  if (!pricingByPath.has(pricingPath)) {
    try {
      pricingByPath.set(pricingPath, JSON.parse(fs.readFileSync(pricingPath, 'utf8')));
    } catch {
      pricingByPath.set(pricingPath, null);
    }
  }
  return pricingByPath.get(pricingPath);
}

/** The cost of a token-usage total from getTokenUsage(): the per-call priced sum when
 * there is one (calls may use different models), else priced at `model`'s rates. */
export function usageCost(usage, model) {
  if (Number.isFinite(usage?.costUsd) && (usage.costUsd > 0 || !(usage.inputTokens || usage.outputTokens))) return usage.costUsd;
  return computeCost(usage, model).totalCost;
}

/**
 * Computes cost in USD from token usage using pricing JSON.
 *
 * @param {{ inputTokens: number, outputTokens: number }} usage - Token counts
 * @param {string} [model] - Model ID for pricing lookup (default: the default model)
 * @param {string} [pricingPath] - Path to grok-pricing.json (default: next to this file)
 * @returns {{ inputCost: number, outputCost: number, totalCost: number }}
 */
export function computeCost(usage, model = defaultModel(), pricingPath) {
  const pricing = loadPricing(pricingPath ?? path.join(__dirname, 'grok-pricing.json'));
  if (!pricing) {
    return { inputCost: 0, outputCost: 0, totalCost: 0 };
  }

  const rates = pricing[model] ?? pricing[PRICING_FALLBACK_MODEL];
  if (!rates) {
    return { inputCost: 0, outputCost: 0, totalCost: 0 };
  }

  const inputPerMillion = rates.input_per_million ?? 0;
  const outputPerMillion = rates.output_per_million ?? 0;
  const inputCost = (usage.inputTokens / 1e6) * inputPerMillion;
  const outputCost = (usage.outputTokens / 1e6) * outputPerMillion;

  return {
    inputCost,
    outputCost,
    totalCost: inputCost + outputCost,
  };
}
