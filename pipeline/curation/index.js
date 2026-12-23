/**
 * The site's editor: whether an article's claim is good enough to list on the public feed
 * (Discover, search, following, profiles). Every article is still made, and opens by its link,
 * whatever this says.
 *
 * It asks TypeSafe's Jev (a fast decision model, not a writer) which kind of claim this is, out of
 * criteria.json's labels. Each label is listed or hidden; the claim is listed when the listed
 * labels together are more likely than not.
 */

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { TypeSafeClient, choice } from '@typesafe-ai/sdk';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CRITERIA = JSON.parse(fs.readFileSync(path.join(__dirname, 'criteria.json'), 'utf8'));
const MODEL = 'jev-latest';
// Listed when the listed labels' probabilities add up to at least this,
const LISTED_AT = 0.5;
// unless it may well be one of these: when unsure about them, hide.
const HIDE_WHEN_UNSURE = ['hate', 'sexual', 'self_or_private_person'];
const UNSURE_AT = 0.3;

// An article is hidden when its headline is at least this likely to be a smear (criteria.json's headline).
const SMEAR_AT = 0.75;

/** Which version of the rules a verdict was made under: verdicts made under older rules are made
 * again (server/data/listing.js). */
export const RULES_VERSION = crypto
  .createHash('sha256')
  .update(JSON.stringify({ CRITERIA, MODEL, LISTED_AT, HIDE_WHEN_UNSURE, UNSURE_AT, SMEAR_AT }), 'utf8')
  .digest('hex')
  .slice(0, 16);

const QUESTION = choice(
  CRITERIA.instructions,
  Object.fromEntries(Object.entries(CRITERIA.labels).map(([label, { description }]) => [label, description]))
);

const HEADLINE_QUESTION = choice(CRITERIA.headline.instructions, CRITERIA.headline.labels);

/** Whether the editor can run here. */
export function hasEditorKey() {
  return Boolean(process.env.JEV_API_KEY?.trim());
}

let client = null;
function getClient() {
  client ??= new TypeSafeClient({ apiKey: process.env.JEV_API_KEY?.trim(), defaultModel: MODEL, logLevel: 'error' });
  return client;
}

/**
 * @param {string} claim
 * @returns {Promise<{ listed: boolean, reason: string }>}
 */
export async function judgeClaim(claim) {
  const { answers } = await getClient().systemOne({ state: { claim }, questions: { kind: QUESTION } });
  const { choice: label, probabilities } = answers?.kind ?? {};
  if (!CRITERIA.labels[label] || !probabilities) throw new Error('The editor gave no verdict.');

  const p = (name) => Number(probabilities[name]) || 0;
  const labels = Object.entries(CRITERIA.labels);
  const byLikelihood = (side) =>
    labels.filter(([, rule]) => rule.listed === side).map(([name]) => name).sort((a, b) => p(b) - p(a));
  const pListed = labels.filter(([, { listed }]) => listed).reduce((sum, [name]) => sum + p(name), 0);
  const pUnsure = HIDE_WHEN_UNSURE.reduce((sum, name) => sum + p(name), 0);
  const unsure = pListed >= LISTED_AT && pUnsure >= UNSURE_AT;
  const listed = pListed >= LISTED_AT && !unsure;

  // The most likely label on the side the verdict landed on (the one it was listed or hidden for),
  // and the other side's, so an admin can see how close it was.
  const why = unsure ? [...HIDE_WHEN_UNSURE].sort((a, b) => p(b) - p(a))[0] : byLikelihood(listed)[0];
  const other = unsure ? byLikelihood(true)[0] : byLikelihood(!listed)[0];
  const pct = (value) => `${Math.round(value * 100)}%`;
  const verdict = unsure
    ? `possibly ${CRITERIA.labels[why].name} (${pct(pUnsure)})`
    : `${CRITERIA.labels[why].name} (${pct(listed ? pListed : 1 - pListed)} ${listed ? 'listed' : 'hidden'})`;
  return { listed, reason: `${verdict}; next: ${CRITERIA.labels[other].name} ${pct(p(other))}` };
}

/**
 * The verdict on a finished article: its claim's, unless its headline reads as a real smear. A
 * harmless claim can still come out ugly: "Democrats eat children" is absurd, an article arguing
 * it in earnest from blood libel isn't.
 * @param {{ listed: boolean, reason: string }|null} verdict - judgeClaim's
 * @param {string|null} headline
 */
export async function judgeHeadline(verdict, headline) {
  if (!verdict?.listed || !headline) return verdict;
  const { answers } = await getClient().systemOne({ state: { headline }, questions: { headline: HEADLINE_QUESTION } });
  const smear = answers?.headline?.probabilities?.smear;
  if (smear === undefined) throw new Error('The editor gave no verdict on the headline.');
  if (Number(smear) < SMEAR_AT) return verdict;
  return { listed: false, reason: `the headline reads as a smear (${Math.round(smear * 100)}%); the claim: ${verdict.reason}` };
}
