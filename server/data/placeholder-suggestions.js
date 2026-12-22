/**
 * Persists the pool of example beliefs the landing page's animated
 * placeholder cycles through, in Postgres (see db/pool.js) — editable from
 * /admin instead of a config file, so new ideas can be added on the fly
 * with no deploy. Same "survive restarts and redeploys" reasoning as
 * site-lock.js.
 *
 * Seeded once, the first time the table is found empty, from the list that
 * used to live in config/placeholder_suggestions.txt (and, before that, a
 * hard-coded array in index.html) — see SEED_SUGGESTIONS below. That file
 * is no longer read by anything after this change.
 */

import { getPool } from '../db/pool.js';

const SEED_SUGGESTIONS = [
  "EV's destroy the grid",
  'Squirrels are russian spies',
  'Pigeons recharge on power lines',
  'Eating poo is good for you',
  'Wifi can control your thoughts',
  'LEDs cause skin cancer',
  '5G towers control the weather',
  "children's cereal contains addictive drugs",
  'AC companies are causing global warming',
  'Cats secretly understand english',
  'Mosquitoes are government blood collectors',
  'Autocorrect intentionally causes drama',
  'Costco loses money on hot dogs to collect DNA',
  'We have a finite number of heartbeats',
];

// Added later, each batch once (by name): favourites from real user claims. An entry
// already in the pool is skipped, and a batch never runs again, so deleting one from
// /admin sticks.
const ADDED_BATCHES = {
  'user-favourites-2026-12': [
    'Cereal is soup',
    'Tequila keeps you young',
    'Restaurants have rats controlling the chefs by pulling their hair',
    'Zebras are just horses that have been painted',
    'Cats lay eggs',
    'Squidward is the greatest cartoon character',
    'Pokémon Platinum is the greatest Pokémon game ever',
    'Stars are just hallucinations',
    'Every cell in your body has its own soul',
    'The US government has bombs made out of bats',
    'Humans once had six toes on each foot',
    'Two spaces after a period is correct',
    'Allergies are just people being wimps',
    'The moon is made of cheese',
  ],
  // Claims about someone in your life: the site asks a couple of questions first (pipeline/router/).
  'personal-2026-12': [
    'My friend Derek is a huge simp',
    'My roommate is secretly a raccoon',
    'My little brother is an evil genius',
  ],
};

async function addBatches(pool) {
  await pool.query('CREATE TABLE IF NOT EXISTS placeholder_suggestion_batches (name TEXT PRIMARY KEY)');
  for (const [name, texts] of Object.entries(ADDED_BATCHES)) {
    const { rowCount } = await pool.query(
      'INSERT INTO placeholder_suggestion_batches (name) VALUES ($1) ON CONFLICT DO NOTHING',
      [name]
    );
    if (rowCount === 0) continue;
    for (const text of texts) {
      await pool.query(
        `INSERT INTO placeholder_suggestions (text)
         SELECT $1 WHERE NOT EXISTS (SELECT 1 FROM placeholder_suggestions WHERE lower(text) = lower($1))`,
        [text]
      );
    }
  }
}

let ensureTablePromise = null;

async function seedIfEmpty(pool) {
  const { rows } = await pool.query('SELECT 1 FROM placeholder_suggestions LIMIT 1');
  if (rows.length > 0) return;
  for (const text of SEED_SUGGESTIONS) {
    await pool.query('INSERT INTO placeholder_suggestions (text) VALUES ($1)', [text]);
  }
}

function ensureTable() {
  const pool = getPool();
  if (!pool) return Promise.resolve(false);
  if (!ensureTablePromise) {
    ensureTablePromise = pool
      .query(
        `CREATE TABLE IF NOT EXISTS placeholder_suggestions (
           id SERIAL PRIMARY KEY,
           text TEXT NOT NULL,
           created_at TIMESTAMPTZ NOT NULL DEFAULT now()
         )`
      )
      .then(() => seedIfEmpty(pool))
      .then(() => addBatches(pool))
      .then(() => true)
      .catch((error) => {
        ensureTablePromise = null;
        throw error;
      });
  }
  return ensureTablePromise;
}

/** Public: just the text values, for the animated placeholder to cycle
 * through. Falls back to the seed list if the DB is unreachable or
 * unconfigured, so the animation still has something to show. */
export async function listPlaceholderSuggestionTexts() {
  const pool = getPool();
  if (!pool) return [...SEED_SUGGESTIONS];
  try {
    await ensureTable();
    const { rows } = await pool.query('SELECT text FROM placeholder_suggestions ORDER BY created_at ASC, id ASC');
    return rows.map((row) => row.text);
  } catch (error) {
    console.error('[placeholder-suggestions] list failed, falling back to seed list:', error?.message ?? error);
    return [...SEED_SUGGESTIONS];
  }
}

/** Admin: full rows (id + text) so the dashboard can edit/delete individual entries. */
export async function listPlaceholderSuggestions() {
  const pool = getPool();
  if (!pool) return [];
  await ensureTable();
  const { rows } = await pool.query('SELECT id, text FROM placeholder_suggestions ORDER BY created_at ASC, id ASC');
  return rows;
}

export async function addPlaceholderSuggestion(text) {
  const pool = getPool();
  if (!pool) throw new Error('DATABASE_URL is not set');
  await ensureTable();
  const { rows } = await pool.query(
    'INSERT INTO placeholder_suggestions (text) VALUES ($1) RETURNING id, text',
    [text]
  );
  return rows[0];
}

export async function updatePlaceholderSuggestion(id, text) {
  const pool = getPool();
  if (!pool) throw new Error('DATABASE_URL is not set');
  await ensureTable();
  const { rows } = await pool.query(
    'UPDATE placeholder_suggestions SET text = $1 WHERE id = $2 RETURNING id, text',
    [text, id]
  );
  return rows[0] ?? null;
}

export async function deletePlaceholderSuggestion(id) {
  const pool = getPool();
  if (!pool) throw new Error('DATABASE_URL is not set');
  await ensureTable();
  const { rowCount } = await pool.query('DELETE FROM placeholder_suggestions WHERE id = $1', [id]);
  return rowCount > 0;
}
