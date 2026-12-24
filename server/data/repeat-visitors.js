/**
 * The admin page's repeat-visitor report: who comes back, without accounts. People who make
 * articles are told apart by users.id (a guest's row lasts as long as their imright_guest cookie),
 * readers by the imright_vid cookie on article_views. The two can't be added up: nothing stored says
 * which reader is which maker.
 *
 * A visit is activity more than VISIT_GAP after the person's last, so an evening that runs past
 * midnight is one visit. Someone is returning from their second visit on.
 *
 * Left out: admin accounts, and everything in internal_visitors. A browser gets in there when it is
 * used as an admin (signed in to an admin account, or to /admin). It is known by its cookies, not its
 * address, so it stays left out when signed out or on a VPN. A private window or cleared cookies is
 * a new browser until it is used as an admin too.
 */
import { and, eq, sql } from 'drizzle-orm';
import { getDb, schema } from '../db/index.js';
import { GUEST_COOKIE_NAME } from '../auth/accounts.js';
import { parseCookies } from '../auth/password-gate.js';

const VISIT_GAP = sql`interval '6 hours'`;
const AUTOMATED_UA = /^(node|curl|undici|python|axios|wget)\b|HeadlessChrome|Playwright|Puppeteer/i;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const RETURN_DAYS = [1, 7, 30];

/** This browser's ids: its visitor cookie and its guest, if it has one (also behind a signed-in account). */
async function browserIds(db, req) {
  const ids = new Set([req.identity?.visitorId]);
  if (req.user?.isGuest) ids.add(req.user.id);
  const guestCookieId = parseCookies(req.headers.cookie)[GUEST_COOKIE_NAME];
  if (!req.user?.isGuest && UUID.test(guestCookieId ?? '')) {
    const [guest] = await db
      .select({ id: schema.users.id })
      .from(schema.users)
      .where(and(eq(schema.users.guestCookieId, guestCookieId), eq(schema.users.isGuest, true)));
    ids.add(guest?.id);
  }
  return [...ids].filter((id) => UUID.test(id ?? ''));
}

async function markInternal(db, ids, reason) {
  if (ids.length === 0) return;
  await db.insert(schema.internalVisitors).values(ids.map((id) => ({ id, reason }))).onConflictDoNothing();
}

const logFailure = (error) => console.error('[repeat-visitors] could not note a device:', error?.message ?? error);

const notedAdminDevices = new Set(); // so a device is written once per process, not on every request

/** Call on a request made as an admin: leaves this browser out of the report, from its first visit on. */
export async function noteAdminDevice(req) {
  const db = getDb();
  if (!db) return;
  const key = `${req.identity?.visitorId} ${parseCookies(req.headers.cookie)[GUEST_COOKIE_NAME] ?? ''}`;
  if (notedAdminDevices.has(key)) return;
  notedAdminDevices.add(key);
  try {
    await markInternal(db, await browserIds(db, req), 'admin');
  } catch (error) {
    notedAdminDevices.delete(key);
    logFailure(error);
  }
}

/** Call when a visitor makes or opens an article: a script is left out, and so is a new guest (or
 * visitor cookie) on a browser that already is. */
export async function noteVisitor(req) {
  const db = getDb();
  if (!db) return;
  try {
    const ids = await browserIds(db, req);
    if (AUTOMATED_UA.test(req.headers['user-agent'] ?? '')) return await markInternal(db, ids, 'automated');
    if (ids.length < 2) return;
    const [known] = await db
      .select({ reason: schema.internalVisitors.reason })
      .from(schema.internalVisitors)
      .where(sql`${schema.internalVisitors.id} IN ${ids}`)
      .limit(1);
    if (known) await markInternal(db, ids, known.reason);
  } catch (error) {
    logFailure(error);
  }
}

// A run whose article is gone (it failed, or was deleted) still counts; otherwise the article does,
// since signing in moves a guest's articles to the account but not the runs.
const MAKERS = sql`
  SELECT owner_user_id AS person, created_at AS at FROM articles
  UNION ALL SELECT owner_user_id, created_at FROM pipeline_runs WHERE article_id IS NULL`;
const READERS = sql`SELECT visitor_id AS person, created_at AS at FROM article_views`;

const visitsOf = (activity) => sql`
  WITH activity AS (${activity}),
  counted AS (
    SELECT person, at FROM activity a
    WHERE NOT EXISTS (SELECT 1 FROM internal_visitors i WHERE i.id = a.person)
      AND NOT EXISTS (SELECT 1 FROM users u WHERE u.id = a.person AND u.is_admin)
  ),
  gaps AS (SELECT person, at, at - lag(at) OVER (PARTITION BY person ORDER BY at) AS gap FROM counted),
  numbered AS (
    SELECT person, at, count(*) FILTER (WHERE gap IS NULL OR gap > ${VISIT_GAP}) OVER (PARTITION BY person ORDER BY at) AS visit
    FROM gaps
  )`;

async function summarize(db, activity, { since, timeZone }) {
  const visits = visitsOf(activity);
  const query = async (rest) => (await db.execute(sql`${visits} ${rest}`)).rows;
  const [[totals], daily, [kept]] = await Promise.all([
    query(sql`
      SELECT count(*)::int AS people, count(*) FILTER (WHERE last_visit > 1)::int AS returning,
             count(*) FILTER (WHERE actions > 1)::int AS more_than_one, coalesce(sum(actions), 0)::int AS actions
      FROM (SELECT person, max(visit) AS last_visit, count(*) AS actions FROM numbered WHERE at >= ${since} GROUP BY person) p`),
    query(sql`
      SELECT day, count(*) FILTER (WHERE first_visit = 1)::int AS new, count(*) FILTER (WHERE first_visit > 1)::int AS returning
      FROM (
        SELECT person, to_char(started AT TIME ZONE ${timeZone}, 'YYYY-MM-DD') AS day, min(visit) AS first_visit
        FROM (SELECT person, visit, min(at) AS started FROM numbered GROUP BY person, visit) v
        WHERE started >= ${since} GROUP BY 1, 2
      ) d GROUP BY day ORDER BY day DESC`),
    // Of everyone first seen at least N days ago, how many were seen N or more days after that.
    query(sql`
      SELECT ${sql.join(
        RETURN_DAYS.map((n) => sql`
          count(*) FILTER (WHERE first_at <= now() - ${n} * interval '1 day')::int AS ${sql.raw(`of_${n}`)},
          count(*) FILTER (WHERE last_at >= first_at + ${n} * interval '1 day')::int AS ${sql.raw(`back_${n}`)}`),
        sql`, `
      )}
      FROM (SELECT person, min(at) AS first_at, max(at) AS last_at FROM numbered GROUP BY person) p`),
  ]);
  return {
    people: totals.people,
    returning: totals.returning,
    moreThanOne: totals.more_than_one,
    actions: totals.actions,
    daily,
    cameBack: RETURN_DAYS.map((n) => ({ days: n, people: kept[`back_${n}`], of: kept[`of_${n}`] })),
  };
}

function validTimeZone(timeZone) {
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone }).resolvedOptions().timeZone;
  } catch {
    return 'UTC';
  }
}

/** `days`: 7, 30, 90, or anything else for all time. `timeZone`: an IANA name, for where days begin. */
export async function repeatVisitorReport({ days, timeZone } = {}) {
  const db = getDb();
  if (!db) return { makers: null, readers: null, regulars: [], leftOut: 0 };
  const range = [7, 30, 90].includes(Number(days)) ? Number(days) : null;
  const since = new Date(range ? Date.now() - range * 24 * 60 * 60 * 1000 : 0).toISOString();
  const options = { since, timeZone: validTimeZone(timeZone || 'UTC') };
  const [makers, readers, { rows: regulars }, { rows: [{ count }] }] = await Promise.all([
    summarize(db, MAKERS, options),
    summarize(db, READERS, options),
    db.execute(sql`${visitsOf(MAKERS)}
      SELECT coalesce(u.username::text, 'Guest ' || left(n.person::text, 4)) AS name, max(n.visit)::int AS visits,
             count(*)::int AS articles, min(n.at) AS first_at, max(n.at) AS last_at
      FROM numbered n JOIN users u ON u.id = n.person
      GROUP BY n.person, u.username HAVING max(n.visit) > 1 AND max(n.at) >= ${since}
      ORDER BY visits DESC, last_at DESC LIMIT 20`),
    db.execute(sql`SELECT count(*)::int AS count FROM internal_visitors`),
  ]);
  return { days: range, makers, readers, regulars, leftOut: count };
}
