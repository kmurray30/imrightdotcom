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
// Listed when the listed labels' probabilities add up to at least this.
const LISTED_AT = 0.5;

/** Which version of the rules a verdict was made under: verdicts made under older rules are made
 * again (server/data/listing.js). */
export const RULES_VERSION = crypto
  .createHash('sha256')
  .update(JSON.stringify({ CRITERIA, MODEL, LISTED_AT }), 'utf8')
  .digest('hex')
  .slice(0, 16);

const QUESTION = choice(
  CRITERIA.instructions,
  Object.fromEntries(Object.entries(CRITERIA.labels).map(([label, { description }]) => [label, description]))
);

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

  const pListed = Object.entries(CRITERIA.labels)
    .filter(([, { listed }]) => listed)
    .reduce((sum, [name]) => sum + (Number(probabilities[name]) || 0), 0);
  const listed = pListed >= LISTED_AT;
  // The most likely label on the side the verdict landed on: the one it was listed or hidden for.
  const [why] = Object.entries(CRITERIA.labels)
    .filter(([, rule]) => rule.listed === listed)
    .sort(([a], [b]) => (Number(probabilities[b]) || 0) - (Number(probabilities[a]) || 0))[0];
  const pct = Math.round((listed ? pListed : 1 - pListed) * 100);
  return { listed, reason: `${CRITERIA.labels[why].name} (${pct}% ${listed ? 'listed' : 'hidden'})` };
}
