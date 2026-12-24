/**
 * Everything under /api that isn't auth (account.js) or the /api/run
 * pipeline itself: article visibility/history, likes, bookmarks, follows,
 * comments, and the Discover/Following/Search feeds. Mounted at /api in
 * server/index.js. See the plan's Backend API table for the full route list.
 */

import { Router } from 'express';
import { requireAccount } from '../auth/require-account.js';
import { requireAdmin } from '../auth/require-admin.js';
import { ensureOwner } from '../auth/accounts.js';
import { HttpError } from '../http-error.js';
import { buildHtml as buildDebugHtml } from '../../pipeline/debug-view/index.js';
import * as Articles from '../data/articles.js';
import { recheckHeadline, setListing } from '../data/listing.js';
import { canRerun, regenerateArticle, regenerationState, rerunListedArticles } from '../data/rerun.js';
import { rerollHeadline } from '../data/headline-backfill.js';
import { getSpanIndex } from '../../pipeline/stages/wiki_searcher/spanIndex.js';
import * as Feedback from '../data/feedback.js';
import * as Reports from '../data/reports.js';
import { checkRunAbuse } from '../auth/identity.js';
import { getClientIp } from '../auth/password-gate.js';
import { tooManyRuns } from '../auth/run-limits.js';
import { countRunsToday } from '../data/pipeline-runs.js';
import { noteVisitor } from '../data/repeat-visitors.js';

export const socialRouter = Router();

function parseCursor(req) {
  const cursor = Number(req.query.cursor);
  return Number.isInteger(cursor) && cursor >= 0 ? cursor : 0;
}

// ---- Articles: history + visibility ----

socialRouter.get('/me/articles', async (req, res, next) => {
  try {
    if (!req.user) {
      res.json({ articles: [], nextCursor: null });
      return;
    }
    const page = await Articles.listMyArticles(req.user.id, { cursor: parseCursor(req) });
    res.json({ articles: page.items, nextCursor: page.nextCursor });
  } catch (error) {
    next(error);
  }
});

socialRouter.get('/articles/:id', async (req, res, next) => {
  try {
    const article = await Articles.getArticleById(req.params.id, req.user?.id);
    if (!article) throw new HttpError(404, 'article_not_found');
    // No visibility check here on purpose: any article, public or private, is
    // reachable via its direct link (requirement 4). Visibility only gates
    // Discover listing, handled separately below.
    // Whether the site lists it, and why, is for admins only.
    const { listingStatus, listingReason, listingDecidedBy, ...rest } = article;
    // A reroll in progress (or one that just failed): for whoever may reroll it.
    const regeneration = mayReroll(req, article) ? { regeneration: await regenerationState(article.id) } : {};
    res.json({ article: { ...(req.user?.isAdmin ? article : rest), ...regeneration } });
  } catch (error) {
    next(error);
  }
});

// Guest-ok, and deliberately not keyed to the guest/account identity system
// (see schema.js's articleViews docstring) — a view has to count for every
// visitor, including one who has never generated or liked anything, without
// minting a permanent `users` row on every single pageview. req.identity is
// set for every request by the global middleware in server/index.js, so this
// never fails for lack of an identity the way an account-gated action might.
socialRouter.post('/articles/:id/view', async (req, res, next) => {
  try {
    const result = await Articles.recordArticleView({ articleId: req.params.id, visitorId: req.identity.visitorId });
    noteVisitor(req);
    res.json(result);
  } catch (error) {
    next(error);
  }
});

socialRouter.patch('/articles/:id/visibility', requireAccount, async (req, res, next) => {
  try {
    const { isPublic } = req.body ?? {};
    if (typeof isPublic !== 'boolean') throw new HttpError(400, 'invalid_body');
    const article = await Articles.setArticleVisibility({ articleId: req.params.id, userId: req.user.id, isPublic });
    res.json({ article });
  } catch (error) {
    next(error);
  }
});

// Not gated by requireAccount on purpose: a guest can delete their own
// guest-owned articles too (this only ever touches your own content).
// Articles.deleteArticle's ownership check 403s anyone else, including a
// visitor with no identity at all (req.user is then undefined).
socialRouter.delete('/articles/:id', async (req, res, next) => {
  try {
    if (!req.user) throw new HttpError(403, 'account_required');
    await Articles.deleteArticle({ articleId: req.params.id, userId: req.user.id, isAdmin: req.user.isAdmin });
    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
});

// Admin-only: the full pipeline visualization (angles, wiki search/filter,
// link validation, raw LLM inputs/outputs, counterarguer) for any article,
// durable across redeploys — see schema.js's pipelineDebug docstring for why
// this couldn't just stay the existing disk-cache-based CLI tool. Served as
// a plain self-contained HTML page (buildHtml() already embeds its own CSS/
// JS), not JSON for a React view — same reasoning as the CLI's debug output,
// there's no reason to rebuild that visualization as a SPA page.
socialRouter.get('/articles/:id/debug', requireAdmin, async (req, res, next) => {
  try {
    const debugData = await Articles.getDebugDataForArticle(req.params.id);
    if (!debugData) throw new HttpError(404, 'debug_data_not_found');
    res.type('html').send(buildDebugHtml(debugData));
  } catch (error) {
    next(error);
  }
});

// ---- Article likes ----

// Guest-ok, on purpose: liking is real engagement worth counting even from
// someone who never made an account, and a guest's `users` row (see
// ensureOwner) already gives article_likes a stable per-browser identity to
// key its unique constraint on — same idempotency guarantee an account gets,
// just scoped to this browser instead of a login. This does mean a guest can
// clear cookies to re-like, same tradeoff as any anonymous-engagement metric.
socialRouter.post('/articles/:id/like', async (req, res, next) => {
  try {
    const owner = await ensureOwner(req, res);
    res.json(await Articles.likeArticle({ userId: owner.id, articleId: req.params.id }));
  } catch (error) {
    next(error);
  }
});

socialRouter.delete('/articles/:id/like', async (req, res, next) => {
  try {
    const owner = await ensureOwner(req, res);
    res.json(await Articles.unlikeArticle({ userId: owner.id, articleId: req.params.id }));
  } catch (error) {
    next(error);
  }
});

// ---- Bookmarks ----

socialRouter.post('/articles/:id/bookmark', requireAccount, async (req, res, next) => {
  try {
    const folders = await Articles.quickBookmark({ userId: req.user.id, articleId: req.params.id });
    res.json({ folders });
  } catch (error) {
    next(error);
  }
});

socialRouter.get('/articles/:id/bookmark-folders', requireAccount, async (req, res, next) => {
  try {
    const folders = await Articles.listBookmarkFoldersForArticle({ userId: req.user.id, articleId: req.params.id });
    res.json({ folders });
  } catch (error) {
    next(error);
  }
});

socialRouter.put('/articles/:id/bookmark-folders/:folderId', requireAccount, async (req, res, next) => {
  try {
    const { checked } = req.body ?? {};
    if (typeof checked !== 'boolean') throw new HttpError(400, 'invalid_body');
    const folders = await Articles.setBookmarkFolderMembership({
      userId: req.user.id,
      articleId: req.params.id,
      folderId: req.params.folderId,
      checked,
    });
    res.json({ folders });
  } catch (error) {
    next(error);
  }
});

socialRouter.get('/bookmark-folders', requireAccount, async (req, res, next) => {
  try {
    res.json({ folders: await Articles.listBookmarkFolders(req.user.id) });
  } catch (error) {
    next(error);
  }
});

socialRouter.get('/bookmark-folders/:folderId/articles', requireAccount, async (req, res, next) => {
  try {
    const page = await Articles.listBookmarkFolderArticles({
      userId: req.user.id,
      folderId: req.params.folderId,
      cursor: parseCursor(req),
    });
    res.json({ articles: page.items, nextCursor: page.nextCursor });
  } catch (error) {
    next(error);
  }
});

socialRouter.post('/bookmark-folders', requireAccount, async (req, res, next) => {
  try {
    const folder = await Articles.createBookmarkFolder({ userId: req.user.id, name: req.body?.name });
    res.json({ folder });
  } catch (error) {
    next(error);
  }
});

// ---- Follows ----

socialRouter.post('/users/:userId/follow', requireAccount, async (req, res, next) => {
  try {
    res.json(await Articles.followUser({ followerId: req.user.id, followeeId: req.params.userId }));
  } catch (error) {
    next(error);
  }
});

socialRouter.delete('/users/:userId/follow', requireAccount, async (req, res, next) => {
  try {
    res.json(await Articles.unfollowUser({ followerId: req.user.id, followeeId: req.params.userId }));
  } catch (error) {
    next(error);
  }
});

socialRouter.get('/users/by-username/:username', async (req, res, next) => {
  try {
    const user = await Articles.getUserByUsername(req.params.username);
    if (!user) throw new HttpError(404, 'user_not_found');
    // So the profile's Follow button starts in the right state.
    const followedByViewer = await Articles.isFollowing({ followerId: req.user?.id, followeeId: user.id });
    res.json({ user: { ...user, followedByViewer } });
  } catch (error) {
    next(error);
  }
});

socialRouter.get('/users/:userId/articles', async (req, res, next) => {
  try {
    const page = await Articles.listPublicArticlesByUser(req.params.userId, { cursor: parseCursor(req), viewerId: req.user?.id ?? null });
    res.json({ articles: page.items, nextCursor: page.nextCursor });
  } catch (error) {
    next(error);
  }
});

/** Admin: list an article on the public feeds, or hide it from them (the editor won't override this). */
socialRouter.patch('/articles/:id/listing', requireAdmin, async (req, res, next) => {
  try {
    const { listed } = req.body ?? {};
    if (typeof listed !== 'boolean') throw new HttpError(400, 'invalid_body');
    const article = await Articles.getArticleById(req.params.id);
    if (!article) throw new HttpError(404, 'article_not_found');
    const listing = await setListing(article.id, { listed, reason: listed ? 'Listed by an admin.' : 'Hidden by an admin.', decidedBy: 'admin' });
    await Reports.resolveReports(article.id);
    // An older article listed now gets re-run with today's pipeline too (server/data/rerun.js), once
    // the span index is in.
    if (listed && getSpanIndex()) {
      rerunListedArticles().catch((error) => console.error('[rerun] stopped:', error?.message ?? error));
    }
    res.json({ listing });
  } catch (error) {
    next(error);
  }
});

/** Whether this visitor may reroll the article: its owner (a guest's own too), or an admin. */
function mayReroll(req, article) {
  return Boolean(req.user && (req.user.isAdmin || article.ownerUserId === req.user.id));
}

/** The owner or an admin: make the article again from its claim with today's pipeline, in the
 * background (it carries on whether or not the page stays open). The old version is archived first
 * (server/data/rerun.js). Answers with the run to follow on GET /api/stream/:runId. */
socialRouter.post('/articles/:id/regenerate', async (req, res, next) => {
  try {
    const article = await Articles.getArticleById(req.params.id);
    if (!article || !mayReroll(req, article)) throw new HttpError(404, 'article_not_found');
    if (!canRerun()) throw new HttpError(503, 'pipeline_unavailable');
    if (article.articleData?.writing === true) throw new HttpError(409, 'still_writing');
    if (!req.user.isAdmin) {
      // A reroll costs as much as a new article, so it counts towards the same limits.
      const { suspectedAbuse } = checkRunAbuse({ visitorId: req.identity.visitorId, ip: getClientIp(req), claim: article.claimText });
      const refusal = await tooManyRuns({ suspectedAbuse, countToday: countRunsToday });
      if (refusal) throw new HttpError(429, refusal.code);
    }
    const started = regenerateArticle({ articleId: article.id, claimText: article.claimText });
    const regeneration = await regenerationState(article.id);
    res.status(202).json({ runId: typeof started === 'string' ? started : regeneration?.runId ?? null, regeneration });
  } catch (error) {
    next(error);
  }
});

/** The owner or an admin: a new headline for the article as it is (about 15 s; the text stays).
 * Answers with the updated article, or 422 if the model wouldn't write one. */
socialRouter.post('/articles/:id/regenerate-headline', async (req, res, next) => {
  try {
    const article = await Articles.getArticleById(req.params.id, req.user?.id);
    if (!article || !mayReroll(req, article)) throw new HttpError(404, 'article_not_found');
    if (!canRerun()) throw new HttpError(503, 'pipeline_unavailable');
    if (article.articleData?.writing) throw new HttpError(409, 'still_writing');
    const headline = await rerollHeadline({ articleId: article.id, claimText: article.claimText, articleData: article.articleData });
    if (!headline) throw new HttpError(422, 'no_headline');
    await recheckHeadline(article.id, headline);
    const { listingStatus, listingReason, listingDecidedBy, ...updated } = await Articles.getArticleById(article.id, req.user?.id);
    const listing = req.user.isAdmin ? { listingStatus, listingReason, listingDecidedBy } : {};
    res.json({ article: { ...updated, ...listing, regeneration: await regenerationState(article.id) } });
  } catch (error) {
    next(error);
  }
});

socialRouter.get('/users/:userId/followers', async (req, res, next) => {
  try {
    res.json({ followers: await Articles.listFollowers(req.params.userId) });
  } catch (error) {
    next(error);
  }
});

socialRouter.get('/users/:userId/following', async (req, res, next) => {
  try {
    res.json({ following: await Articles.listFollowing(req.params.userId) });
  } catch (error) {
    next(error);
  }
});

// ---- Comments ----

socialRouter.get('/articles/:id/comments', async (req, res, next) => {
  try {
    const seed = typeof req.query.seed === 'string' ? req.query.seed : '';
    const comments = await Articles.listComments({
      articleId: req.params.id,
      seed,
      cursor: parseCursor(req),
      viewerId: req.user?.id,
    });
    res.json({ comments });
  } catch (error) {
    next(error);
  }
});

socialRouter.post('/articles/:id/comments', requireAccount, async (req, res, next) => {
  try {
    const comment = await Articles.createComment({ articleId: req.params.id, authorId: req.user.id, body: req.body?.body });
    res.json({ comment });
  } catch (error) {
    next(error);
  }
});

// Guest-ok too — same reasoning as article likes above.
socialRouter.post('/comments/:id/like', async (req, res, next) => {
  try {
    const owner = await ensureOwner(req, res);
    res.json(await Articles.likeComment({ userId: owner.id, commentId: req.params.id }));
  } catch (error) {
    next(error);
  }
});

socialRouter.delete('/comments/:id/like', async (req, res, next) => {
  try {
    const owner = await ensureOwner(req, res);
    res.json(await Articles.unlikeComment({ userId: owner.id, commentId: req.params.id }));
  } catch (error) {
    next(error);
  }
});

// ---- Discover / Following / Search ----

socialRouter.get('/discover', async (req, res, next) => {
  try {
    const seed = typeof req.query.seed === 'string' ? req.query.seed : '';
    const sort = typeof req.query.sort === 'string' ? req.query.sort : undefined;
    const articles = await Articles.discoverFeed({ seed, cursor: parseCursor(req), sort });
    res.json({ articles });
  } catch (error) {
    next(error);
  }
});

socialRouter.get('/discover/following', requireAccount, async (req, res, next) => {
  try {
    const articles = await Articles.followingFeed({ userId: req.user.id, cursor: parseCursor(req) });
    res.json({ articles });
  } catch (error) {
    next(error);
  }
});

socialRouter.get('/discover/search', async (req, res, next) => {
  try {
    const articles = await Articles.searchArticles({ query: req.query.q, cursor: parseCursor(req) });
    res.json({ articles });
  } catch (error) {
    next(error);
  }
});

// ---- Reports ----

/** Anyone: report an article (once per address). Enough reports take it off the feeds until an admin decides. */
socialRouter.post('/articles/:id/report', async (req, res, next) => {
  try {
    await Reports.reportArticle({ articleId: req.params.id, reason: req.body?.reason, address: getClientIp(req) });
    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
});

/** Admin: the reported articles nobody has decided on yet. */
socialRouter.get('/reports', requireAdmin, async (req, res, next) => {
  try {
    res.json({ reports: await Reports.listOpenReports() });
  } catch (error) {
    next(error);
  }
});

// ---- Feedback ----

// Guest-ok, and deliberately not behind ensureOwner: giving feedback
// shouldn't require minting a permanent guest `users` row for a visitor who
// has never generated anything (same reasoning as article views/likes).
// For a real account, the email is always the server-known one, never the
// client-supplied body field — a logged-in submitter can't be spoofed into
// having their feedback attributed to a different address.
socialRouter.post('/feedback', async (req, res, next) => {
  try {
    const email = req.user && !req.user.isGuest ? req.user.email : req.body?.email;
    const feedback = await Feedback.submitFeedback({ userId: req.user?.id ?? null, email, message: req.body?.message });
    res.json({ ok: true, feedback: { id: feedback.id } });
  } catch (error) {
    next(error);
  }
});

// Admin-only: view what's been submitted — see require-admin.js for why a
// non-admin gets 404, not 403, same posture as the pipeline debug route.
socialRouter.get('/feedback', requireAdmin, async (req, res, next) => {
  try {
    const feedback = await Feedback.listFeedback({ cursor: parseCursor(req) });
    res.json({ feedback });
  } catch (error) {
    next(error);
  }
});
