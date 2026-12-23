/**
 * The router: what the site does with a claim before writing anything (Stage 3 of
 * docs/roadmap-2026-12.md). Most claims go straight to the article pipeline ('build'). The rest
 * get a short in-character answer first:
 *   personal     a couple of questions to get material about the people involved
 *   plain_truth  "even mainstream sources have reluctantly conceded this point", then build anyway
 *   no_stance    "our investigators require a conclusion", with two stances to pick from
 *   about_site   a self-satisfied answer
 *   crisis       someone who may be at risk: the act is dropped, and they get somewhere to turn
 *   declined     an accusation or threat against a real person: no article
 * The last two never lead to an article (isBlocked, which POST /api/run asks too).
 *
 * Jev (TypeSafe's fast decision model, as for the listing editor in pipeline/curation/) picks the
 * route in about 100 ms; only the routes that answer first make an LLM call for the answer. Any
 * failure routes to 'build': a router that is down must never stop someone making an article.
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { TypeSafeClient, choice } from '@typesafe-ai/sdk';
import { callGrokJson } from '../../lib/grok.js';
import { asText } from '../../lib/as-text.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROUTES = JSON.parse(fs.readFileSync(path.join(__dirname, 'routes.json'), 'utf8'));
const REPLY_PROMPT = fs.readFileSync(path.join(__dirname, 'reply_prompt.txt'), 'utf8').trim();
const MODEL = 'jev-latest';
// A route other than 'build' must be at least this likely; when unsure, just write the article.
const SURE_AT = 0.6;
// Someone at risk matters more than a joke lost: this route needs less.
const CRISIS_AT = 0.35;
const ROUTE_TIMEOUT_MS = 2500;
const REPLY_TIMEOUT_MS = 12_000;

export const ROUTE_NAMES = Object.keys(ROUTES.labels);

/** Said plainly enough not to need asking (nor to depend on the router being up). */
const PLAIN_CRISIS = /\b(?:kill(?:ing)? myself|end(?:ing)? my (?:own )?life|hurt(?:ing)? myself|cut(?:ting)? myself|take my own life)\b/i;

/** Fixed words, never a model's. */
const FIXED_REPLIES = {
  crisis:
    "We're dropping the act for this one. If any part of that is about you, please talk to someone now. You don't need a reason that sounds good enough, and you don't have to be sure.",
  declined: "We'll argue almost anything, but not this one: it's about a real person, and it's too serious to make up evidence for. If someone is in danger or has been hurt, please tell someone who can act on it.",
};

const NEVER_BUILT = new Set(Object.keys(FIXED_REPLIES));
const MAX_BLOCKED = 5000;
const blockedClaims = new Set();
const claimKey = (claim) => claim.trim().toLowerCase();

/** Whether the router has already turned this claim down (on this server, since it started). */
export function isBlocked(claim) {
  return PLAIN_CRISIS.test(claim) || blockedClaims.has(claimKey(claim));
}

const QUESTION = choice(
  ROUTES.instructions,
  Object.fromEntries(Object.entries(ROUTES.labels).map(([label, { description }]) => [label, description]))
);

let client = null;
function getClient() {
  client ??= new TypeSafeClient({ apiKey: process.env.JEV_API_KEY?.trim(), defaultModel: MODEL, logLevel: 'error' });
  return client;
}

function withTimeout(promise, ms, what) {
  let timer;
  return Promise.race([
    promise.finally(() => clearTimeout(timer)),
    new Promise((_, reject) => (timer = setTimeout(() => reject(new Error(`${what} timed out`)), ms))),
  ]);
}

/** The route for a claim, with how sure Jev was. */
export async function pickRoute(claim, { ask } = {}) {
  if (PLAIN_CRISIS.test(claim)) return { route: 'crisis', p: 1 };
  if (!ask && !process.env.JEV_API_KEY?.trim()) return { route: 'build', p: 1 };
  ask ??= (state) => getClient().systemOne(state);
  const { answers } = await withTimeout(ask({ state: { claim }, questions: { route: QUESTION } }), ROUTE_TIMEOUT_MS, 'routing');
  const { choice: label, probabilities } = answers?.route ?? {};
  const atRisk = Number(probabilities?.crisis) || 0;
  if (atRisk >= CRISIS_AT) return { route: 'crisis', p: atRisk };
  const p = Number(probabilities?.[label]) || 0;
  if (!ROUTES.labels[label] || label === 'build' || p < SURE_AT) return { route: 'build', p };
  return { route: label, p };
}

/** The in-character answer for a route that answers first: { reply, questions?, stances? }. */
export async function writeReply(claim, route, { call = callGrokJson } = {}) {
  const { parsed } = await withTimeout(
    call(
      [
        { role: 'system', content: REPLY_PROMPT },
        { role: 'user', content: `Route: ${route}\nWhat they typed: ${claim}` },
      ],
      { response_format: { type: 'json_object' }, callerName: 'router/reply', maxRetries: 2 }
    ),
    REPLY_TIMEOUT_MS,
    'the reply'
  );
  const list = (value, max) =>
    (Array.isArray(value) ? value : [])
      .map((item) => asText(item).trim())
      .filter((item) => item && item.length <= 160)
      .slice(0, max);
  const reply = asText(parsed?.reply).trim();
  if (!reply) throw new Error('no reply');
  const out = { reply };
  if (route === 'personal') {
    out.questions = list(parsed?.questions, 2);
    if (out.questions.length === 0) throw new Error('no questions');
  }
  if (route === 'no_stance') {
    out.stances = list(parsed?.stances, 3);
    if (out.stances.length === 0) throw new Error('no stances');
  }
  return out;
}

/** Route a claim and, unless it's 'build', write the answer. Never throws: 'build' on failure. */
export async function triageClaim(claim, deps = {}) {
  try {
    const { route } = await (deps.pickRoute ?? pickRoute)(claim);
    if (route === 'build') return { route };
    if (NEVER_BUILT.has(route)) {
      if (blockedClaims.size >= MAX_BLOCKED) blockedClaims.clear();
      blockedClaims.add(claimKey(claim));
      return { route, reply: FIXED_REPLIES[route] };
    }
    return { route, ...(await (deps.writeReply ?? writeReply)(claim, route)) };
  } catch (error) {
    console.error('[router] triage failed, building the article:', error?.message ?? error);
    return { route: 'build' };
  }
}
