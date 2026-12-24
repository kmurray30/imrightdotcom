/**
 * Drizzle schema — the source of truth for every table this plan adds
 * (users, sessions, articles, follows, article_likes, bookmark_folders,
 * bookmark_folder_items, comments, comment_likes). `drizzle-kit generate`
 * reads this file to produce the real migration SQL in ./migrations.
 *
 * `site_lock` (server/data/site-lock.js) is intentionally NOT declared
 * here: it predates this schema and manages its own table via plain `pg` +
 * inline `CREATE TABLE IF NOT EXISTS`.
 */

import {
  pgTable,
  uuid,
  text,
  boolean,
  integer,
  timestamp,
  jsonb,
  real,
  index,
  uniqueIndex,
  primaryKey,
  check,
  customType,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';

// Postgres's citext type has no first-class Drizzle helper; customType is the
// documented escape hatch for exactly this kind of case-insensitive-text need
// (case-insensitive username/email uniqueness without hand-rolled LOWER() indexes).
const citext = customType({ dataType: () => 'citext' });

export const users = pgTable(
  'users',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    isGuest: boolean('is_guest').notNull().default(true),
    // Grants access to the pipeline debug page (GET /api/articles/:id/debug)
    // for any article, not scoped to what this account owns — a support/dev
    // tool, not a social-layer permission. Set directly in the DB (see
    // cli/grant-admin.js); no self-serve signup path, deliberately.
    isAdmin: boolean('is_admin').notNull().default(false),
    username: citext('username').unique(),
    email: citext('email').unique(),
    passwordHash: text('password_hash'),
    displayName: text('display_name').notNull().default('Anonymous'),
    guestCookieId: uuid('guest_cookie_id').unique(),
    failedLoginAttempts: integer('failed_login_attempts').notNull().default(0),
    lockedUntil: timestamp('locked_until', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    claimedAt: timestamp('claimed_at', { withTimezone: true }),
  },
  (table) => [
    index('users_guest_cookie_id_idx').on(table.guestCookieId).where(sql`${table.guestCookieId} is not null`),
    check(
      'users_account_fields_required',
      sql`${table.isGuest} OR (${table.username} IS NOT NULL AND ${table.email} IS NOT NULL AND ${table.passwordHash} IS NOT NULL)`
    ),
  ]
);

export const sessions = pgTable(
  'sessions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
    userAgent: text('user_agent'),
    ip: text('ip'),
  },
  (table) => [
    index('sessions_user_id_idx').on(table.userId),
    index('sessions_expires_at_idx').on(table.expiresAt),
  ]
);

export const articles = pgTable(
  'articles',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerUserId: uuid('owner_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    claimText: text('claim_text').notNull(),
    // Defaults to public: most claims generated here are jokes/bits meant to
    // be shared, not kept private — private is now an explicit opt-out via
    // VisibilityToggle rather than something every article starts as.
    isPublic: boolean('is_public').notNull().default(true),
    // Exactly buildArticleData()'s current shape (title/body/sections/citations/images/counterarguments).
    articleData: jsonb('article_data').notNull(),
    likeCount: integer('like_count').notNull().default(0),
    commentCount: integer('comment_count').notNull().default(0),
    bookmarkCount: integer('bookmark_count').notNull().default(0),
    viewCount: integer('view_count').notNull().default(0),
    // Whether the site lists it on its public feeds (Discover, search, following, others' view of
    // profiles), the site's call on top of the owner's isPublic: 'pending' until the editor
    // (pipeline/curation) judges the claim, then 'listed' or 'hidden'. It opens by its link either way.
    listingStatus: text('listing_status').notNull().default('pending'),
    listingReason: text('listing_reason'),
    // 'editor' (the model), 'reports' (enough readers reported it) or 'admin' (set by hand). The
    // editor judges only its own verdicts again.
    listingDecidedBy: text('listing_decided_by'),
    listingDecidedAt: timestamp('listing_decided_at', { withTimezone: true }),
    // The editor's rules a verdict was made under (pipeline/curation RULES_VERSION): new rules
    // mean its verdicts are made again.
    listingRulesVersion: text('listing_rules_version'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check('articles_listing_status_check', sql`${table.listingStatus} in ('pending', 'listed', 'hidden')`),
    index('articles_listed_idx')
      .on(table.createdAt.desc())
      .where(sql`${table.isPublic} = true and ${table.listingStatus} = 'listed'`),
    index('articles_owner_user_id_idx').on(table.ownerUserId, table.createdAt.desc()),
    index('articles_is_public_idx').on(table.isPublic, table.createdAt.desc()).where(sql`${table.isPublic} = true`),
    index('articles_claim_text_trgm_idx').using('gin', sql`${table.claimText} gin_trgm_ops`),
  ]
);

/** A reader's report of an article (server/data/reports.js). `reporter` is a hash of the article and
 * the reader's address: one report each, no address kept, and not linkable between articles.
 * Resolved once an admin has decided on the article. */
export const articleReports = pgTable(
  'article_reports',
  {
    articleId: uuid('article_id')
      .notNull()
      .references(() => articles.id, { onDelete: 'cascade' }),
    reporter: text('reporter').notNull(),
    reason: text('reason').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
  },
  (table) => [primaryKey({ columns: [table.articleId, table.reporter] })]
);

/** Dedupes views by the existing anonymous `imright_vid` visitor cookie
 * (identity.js), not by users.id — a view has to work for a total drive-by
 * visitor who has never generated or liked anything, and keying it to the
 * guest/account identity system would mean minting a permanent `users` row
 * on every single article pageview (the exact per-pageview-row problem that
 * system was deliberately designed to avoid). visitor_id is therefore a bare
 * cookie value, not a foreign key into users. */
export const articleViews = pgTable(
  'article_views',
  {
    articleId: uuid('article_id')
      .notNull()
      .references(() => articles.id, { onDelete: 'cascade' }),
    visitorId: uuid('visitor_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.articleId, table.visitorId] }),
    index('article_views_article_id_idx').on(table.articleId),
  ]
);

/** Browsers and guests that aren't real visitors, left out of the admin page's repeat-visitor report
 * (server/data/repeat-visitors.js): the site's admins' own devices, and automated tests. `id` is
 * either a visitor cookie (article_views.visitor_id) or a guest's users.id, so no foreign key. */
export const internalVisitors = pgTable('internal_visitors', {
  id: uuid('id').primaryKey(),
  reason: text('reason').notNull(), // 'admin' | 'automated'
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const follows = pgTable(
  'follows',
  {
    followerId: uuid('follower_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    followeeId: uuid('followee_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.followerId, table.followeeId] }),
    index('follows_followee_id_idx').on(table.followeeId),
    check('follows_no_self_follow', sql`${table.followerId} <> ${table.followeeId}`),
  ]
);

export const articleLikes = pgTable(
  'article_likes',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    articleId: uuid('article_id')
      .notNull()
      .references(() => articles.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.articleId] }),
    index('article_likes_article_id_idx').on(table.articleId),
  ]
);

export const bookmarkFolders = pgTable(
  'bookmark_folders',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    isDefault: boolean('is_default').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('bookmark_folders_user_id_name_key').on(table.userId, table.name),
    // Exactly one default ("Unsorted") folder per user: a partial unique
    // index, since a same-table CHECK can't count rows.
    uniqueIndex('bookmark_folders_one_default_per_user').on(table.userId).where(sql`${table.isDefault}`),
  ]
);

export const bookmarkFolderItems = pgTable(
  'bookmark_folder_items',
  {
    folderId: uuid('folder_id')
      .notNull()
      .references(() => bookmarkFolders.id, { onDelete: 'cascade' }),
    articleId: uuid('article_id')
      .notNull()
      .references(() => articles.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.folderId, table.articleId] }),
    index('bookmark_folder_items_article_id_idx').on(table.articleId),
  ]
);

export const comments = pgTable(
  'comments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    articleId: uuid('article_id')
      .notNull()
      .references(() => articles.id, { onDelete: 'cascade' }),
    authorId: uuid('author_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    body: text('body').notNull(),
    likeCount: integer('like_count').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('comments_article_id_idx').on(table.articleId)]
);

export const commentLikes = pgTable(
  'comment_likes',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    commentId: uuid('comment_id')
      .notNull()
      .references(() => comments.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.commentId] }),
    index('comment_likes_comment_id_idx').on(table.commentId),
  ]
);

/**
 * Durable status for a /api/run pipeline execution — the id here is the same
 * runId used in /api/stream/:runId and returned from POST /api/run.
 *
 * Exists specifically so a deploy or crash mid-run doesn't strand the
 * client: run state used to live only in the process's in-memory `activeRuns`
 * Map, so a browser reconnecting to a fresh process (after the old one was
 * killed) got a bare 404 from GET /api/stream/:runId and its EventSource
 * would retry that forever with no feedback — a silent, permanent hang.
 * Now the stream handler falls back to this table when a runId isn't in the
 * current process's memory: 'ready'/'done' replays the real outcome as if
 * nothing happened; 'running' with no in-memory record only happens if the
 * process that was running it died — rather than just reporting that as a
 * failure, the stream handler automatically restarts the pipeline from
 * scratch under the same runId (claimText is kept for exactly this), bounded
 * by retryCount so a claim that deterministically fails can't retry forever
 * and rack up LLM cost.
 */
export const pipelineRuns = pgTable(
  'pipeline_runs',
  {
    id: uuid('id').primaryKey(),
    ownerUserId: uuid('owner_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    claimText: text('claim_text').notNull(),
    // A personal claim's answers, and that its article stays off the public feeds: a restarted run
    // needs both, or it would publish it.
    personal: boolean('personal').notNull().default(false),
    testimony: jsonb('testimony'),
    status: text('status').notNull().default('running'), // running | ready | done | error
    articleId: uuid('article_id').references(() => articles.id, { onDelete: 'set null' }),
    errorMessage: text('error_message'),
    retryCount: integer('retry_count').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check('pipeline_runs_status_check', sql`${table.status} IN ('running', 'ready', 'done', 'error')`),
  ]
);

/**
 * Durable copy of the full per-stage pipeline visualization (angles, wiki
 * search/filter, link validation, raw LLM inputs/outputs, counterarguer) —
 * exactly the `data` shape debug-view's buildHtml() renders. Without
 * this, that data only ever existed as per-stage YAML/JSON files under the
 * project root, which are wiped on every Railway redeploy; this table is
 * what lets an admin view a given article's debug page at any time, not just
 * until the next deploy. One row per article, written once right after the
 * pipeline finishes (see pipeline/index.js's collectDebugData() call and its
 * caller in server/index.js) — never read on a normal article pageview, so it
 * deliberately isn't a column on `articles` itself.
 */
export const pipelineDebug = pgTable('pipeline_debug', {
  articleId: uuid('article_id')
    .primaryKey()
    .references(() => articles.id, { onDelete: 'cascade' }),
  debugData: jsonb('debug_data').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Feedback submitted from the header menu's "Give feedback" item. `userId`
 * is whoever req.user resolved to at submit time (guest or real account),
 * kept only for traceability — `onDelete: 'set null'` so deleting an
 * account doesn't take its feedback history with it. `email` is always a
 * real address to follow up at: a real account's own email (server-trusted,
 * never the client-supplied one — see routes/social.js) for a logged-in
 * submitter, or a typed one for a guest/anonymous visitor, who has no
 * account email to fall back on.
 */
export const feedback = pgTable('feedback', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
  email: text('email').notNull(),
  message: text('message').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Admin-only Workshop workbenches: a claim (and usually the article it came from) whose LLM and
 * search stages an admin runs one at a time, each fed by the previous stage's workbench output or,
 * until that exists, by the source article's (from pipelineDebug). See pipeline/workshop/stages.js.
 * Deliberately NOT a view/branch of `articles`/`pipelineDebug` — a Workshop
 * run must never be reachable from Discover/search/profile/any public
 * listing, so it lives in its own table with no code path that ever joins
 * it into those queries.
 */
export const workshopRuns = pgTable(
  'workshop_runs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    createdByUserId: uuid('created_by_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    // Nullable: null for a workbench started from a typed claim.
    sourceArticleId: uuid('source_article_id').references(() => articles.id, { onDelete: 'set null' }),
    claimText: text('claim_text').notNull(),
    // Runs from before the stage-by-stage workbench only: the stage they started from, and
    // { "1": {provider, model, systemPrompt}, "5": {...}, "7": {...} } for the stages they ran.
    // A workbench keeps both per stage in stageState instead.
    startStage: integer('start_stage'),
    stageConfig: jsonb('stage_config').notNull().default({}),
    // idle (nothing running) | running (one stage is) | done | error (the last stage run failed)
    status: text('status').notNull().default('idle'),
    errorMessage: text('error_message'),
    // What each stage produced, in the shape debug-view's buildHtml() consumes (conspiracy,
    // extracted, tabloidRawOutput, ...), merged in as stages finish.
    resultData: jsonb('result_data'),
    // { seq, stages: { [stageKey]: { status, error, startedAt, output: { seq, inputSeq, inputFrom,
    //   provider, model, systemPrompt, cost, timeMs, inputTokens, outputTokens, finishedAt } } } }
    stageState: jsonb('stage_state').notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('workshop_runs_created_by_user_id_idx').on(table.createdByUserId, table.createdAt.desc()),
    index('workshop_runs_source_article_id_idx').on(table.sourceArticleId),
    check('workshop_runs_status_check', sql`${table.status} IN ('idle', 'running', 'done', 'error')`),
    check('workshop_runs_start_stage_check', sql`${table.startStage} IN (1, 5, 7)`),
  ]
);

/**
 * Persisted, learned "known models" per provider for the Workshop model
 * dropdown. Seeded at migration time with the models already known to this
 * codebase (see lib/grok-pricing.json); grown automatically the first time
 * a custom model string completes a stage without throwing.
 */
export const workshopKnownModels = pgTable(
  'workshop_known_models',
  {
    provider: text('provider').notNull(),
    modelName: text('model_name').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.provider, table.modelName] })]
);

/**
 * Shared link-check cache (see server/data/link-cache.js): one row per
 * citation URL, reused by every article. A working link is trusted for 7 days,
 * then checked again; a dead one is final and never checked again. When a dead
 * link has a Wikipedia archive copy, articles use the archive instead.
 */
export const linkChecks = pgTable('link_checks', {
  url: text('url').primaryKey(),
  ok: boolean('ok').notNull(),
  // lib/linkChecker.js's LinkStatus, plus the issue detail, of the last check.
  linkStatus: text('link_status').notNull(),
  detail: text('detail'),
  // Wikipedia's archive copy of this URL, when a citation offered one.
  archiveUrl: text('archive_url'),
  checkedAt: timestamp('checked_at', { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Every system prompt the live pipeline has used, per LLM stage (1 Conspirator, 5 Tabloid
 * generator, 7 Counterarguer), deduped by hash. The prompt files are recorded at server startup
 * (server/data/prompt-versions.js), and the prompts older articles were made with are backfilled
 * from their pipeline_debug raw inputs in the background (promptVersionsBackfill tracks that). A version's number is its rank by first_seen_at
 * within its stage. Workshop runs with an edited prompt are not recorded here: those live in
 * workshop_runs.stage_config.
 */
export const promptVersions = pgTable(
  'prompt_versions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    stage: integer('stage').notNull(),
    promptHash: text('prompt_hash').notNull(),
    systemPrompt: text('system_prompt').notNull(),
    firstSeenAt: timestamp('first_seen_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('prompt_versions_stage_hash_key').on(table.stage, table.promptHash),
    check('prompt_versions_stage_check', sql`${table.stage} IN (1, 5, 7)`),
  ]
);

/** Progress of the one-time prompt_versions backfill from pipeline_debug: one row, id 1. */
export const promptVersionsBackfill = pgTable('prompt_versions_backfill', {
  id: integer('id').primaryKey(),
  lastArticleId: uuid('last_article_id'),
  done: boolean('done').notNull().default(false),
});

/**
 * An article as it was before a bulk re-run replaced it (server/data/rerun.js): its article data,
 * debug data and listing verdict, kept in case the new version is worse. One row per article per
 * re-run (`batch`); the row also tracks that article's re-run: 'running' until its new version is
 * saved ('done'), or 'failed' (tried again at the next start, up to a few attempts).
 * No foreign key: the old version is kept even if the article is deleted.
 */
export const articleArchives = pgTable(
  'article_archives',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    batch: text('batch').notNull(),
    articleId: uuid('article_id').notNull(),
    claimText: text('claim_text').notNull(),
    articleData: jsonb('article_data').notNull(),
    debugData: jsonb('debug_data'),
    listingStatus: text('listing_status'),
    listingReason: text('listing_reason'),
    listingDecidedBy: text('listing_decided_by'),
    listingRulesVersion: text('listing_rules_version'),
    articleUpdatedAt: timestamp('article_updated_at', { withTimezone: true }),
    archivedAt: timestamp('archived_at', { withTimezone: true }).notNull().defaultNow(),
    status: text('status').notNull().default('running'),
    attempts: integer('attempts').notNull().default(0),
    error: text('error'),
    // The re-run's cost in US dollars, and when its new version was saved.
    costUsd: real('cost_usd'),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
  },
  (table) => [
    uniqueIndex('article_archives_batch_article_idx').on(table.batch, table.articleId),
    check('article_archives_status_check', sql`${table.status} in ('running', 'done', 'failed')`),
  ]
);
