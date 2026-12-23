import { useEffect, useRef, useState } from 'react';
import { NotFound } from '../components/layout/NotFound.jsx';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { api } from '../api/client.js';
import { useApi } from '../hooks/useApi.js';
import { useAuth } from '../context/AuthContext.jsx';
import { ArticleBody } from '../components/article/ArticleBody.jsx';
import { VisibilityToggle } from '../components/article/VisibilityToggle.jsx';
import { ArticleMenu } from '../components/article/ArticleMenu.jsx';
import { RegenerateButton } from '../components/article/RegenerateButton.jsx';
import { SkeletonArticle } from '../components/ui/Skeleton.jsx';
import { Icon } from '../components/ui/Icon.jsx';
import { formatCount } from '../components/ui/formatCount.js';
import { ShareButton } from '../components/article/ShareButton.jsx';
import { ReportArticleModal } from '../components/article/ReportArticleModal.jsx';
import { DeleteArticleModal } from '../components/article/DeleteArticleModal.jsx';
import { LikeButton } from '../components/social/LikeButton.jsx';
import { BookmarkButton } from '../components/social/BookmarkButton.jsx';
import { CommentSection } from '../components/social/CommentSection.jsx';
import { CaseBuilder, REROLL_TOTAL_MS, VERDICT_MS } from '../components/idea-input/CaseBuilder.jsx';
import { showToast } from '../components/ui/Toast.jsx';
import { attachReroll, dismissTask, getTask, startReroll, startRetitle, useTasks, watchTask } from '../tasks/taskStore.js';

// The counterarguments (the RealityCheck antivirus alerts) arrive a little after a new article opens, so
// only an article this new (or one we just opened from a finished run) is
// worth polling for them.
const COUNTERARGUMENT_WAIT_MS = 10 * 60 * 1000;

/** While an article is still being written, how often its page asks for more of it, and for how long. */
const WRITING_POLL_MS = 900;
const WRITING_GIVE_UP_MS = 3 * 60 * 1000;

/** How many times a failed load is tried again (700ms, 1.4s, ... apart). */
const MAX_RETRIES = 5;

/** When the claim was made, in the reader's time zone. Rewrites of the article keep it. */
function GeneratedAt({ createdAt }) {
  const date = new Date(createdAt);
  if (!createdAt || Number.isNaN(date.getTime())) return null;
  return (
    <time className="article-generated-at" dateTime={date.toISOString()}>
      {date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}
    </time>
  );
}

function words(value) {
  if (typeof value === 'string') return value.split(/\s+/).filter(Boolean).length;
  if (Array.isArray(value)) return value.reduce((sum, item) => sum + words(item), 0);
  if (value && typeof value === 'object') return words(value.text ?? value.paragraphs ?? '');
  return 0;
}

/** "4 min read", at about 230 words a minute. */
function ReadTime({ articleData }) {
  if (!articleData) return null;
  const count =
    words(articleData.intro) +
    words(articleData.conclusion) +
    words(articleData.paragraphs) +
    (articleData.sections ?? []).reduce((sum, section) => sum + words(section.heading) + words(section.paragraphs), 0);
  if (!count) return null;
  return (
    <>
      <span className="byline-dot" aria-hidden="true">
        ·
      </span>
      <span className="article-read-time">{Math.max(1, Math.round(count / 230))} min read</span>
    </>
  );
}

/** A new article opens while it's still being written (articleData.writing): asks for the sections
 * finished since, until it's whole. */
function useRestOfArticle(article, onMore) {
  const id = article?.id;
  const writing = article?.articleData?.writing === true;
  const onMoreRef = useRef(onMore);
  useEffect(() => {
    onMoreRef.current = onMore;
  });
  useEffect(() => {
    if (!id || !writing) return undefined;
    const startedAt = Date.now();
    let cancelled = false;
    let timer = 0;
    const ask = async () => {
      const latest = await api.get(`/api/articles/${id}`).then((r) => r.article).catch(() => null);
      if (cancelled) return;
      if (latest) onMoreRef.current(latest);
      if (Date.now() - startedAt < WRITING_GIVE_UP_MS) timer = window.setTimeout(ask, WRITING_POLL_MS);
      else onMoreRef.current({ ...(latest ?? article), articleData: { ...(latest ?? article).articleData, writing: 'failed' } });
    };
    timer = window.setTimeout(ask, WRITING_POLL_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, writing]);
}

const REROLL_RUNNING = 'Regenerating. It runs on the server, so you can leave this page: the new version replaces this one in a minute or two.';

/** The article's rerolls (tasks/taskStore.js): the whole article, shown on its progress card
 * (or, for one started before a restart, a line saying it's running), and a new title. They run in
 * the background: leave the page and they carry on (the corner shows them); come back and they
 * show here again. Once one's done, the page shows the new version. */
function useRerolls(article, { setArticle, setStatus, reload }) {
  const tasks = useTasks();
  const id = article?.id ?? null;
  const reroll = id ? tasks.find((t) => t.key === `reroll-${id}`) ?? null : null;
  const retitle = id ? tasks.find((t) => t.key === `retitle-${id}`) ?? null : null;
  const cardShownRef = useRef(false);

  // One already running on the server (started on another visit, or before a reload): follow it.
  useEffect(() => {
    if (!article) return;
    const regeneration = article.regeneration;
    if (regeneration?.status === 'running' && !getTask(`reroll-${article.id}`)) attachReroll(article);
    else if (regeneration?.status === 'failed' && !getTask(`reroll-${article.id}`)) {
      setStatus(`The last regenerate failed: ${regeneration.error ?? 'unknown error'}`);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  useEffect(() => (reroll ? watchTask(reroll.key) : undefined), [reroll?.key]);
  useEffect(() => (retitle ? watchTask(retitle.key) : undefined), [retitle?.key]);

  async function showResult(task, message) {
    dismissTask(task.key);
    const latest = task.article ?? (await api.get(`/api/articles/${task.articleId}`).then((r) => r.article).catch(() => null));
    if (latest) setArticle(() => latest);
    else reload();
    showToast(message);
  }

  // A new title: a line while it's written, then the page shows it.
  useEffect(() => {
    if (!retitle) return;
    if (retitle.ready) {
      setStatus(null);
      showResult(retitle, 'New title');
    } else if (retitle.error) {
      setStatus(retitle.error);
      dismissTask(retitle.key);
    } else {
      setStatus('Writing a new title…');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [retitle?.key, retitle?.ready, retitle?.error]);

  // The whole article: its card shows it, and its verdict shows the new version. One with no card
  // (no stream to follow), or one that finished while the reader was away, shows it straight away.
  const pollMode = Boolean(reroll) && reroll.runId === null;
  useEffect(() => {
    if (!reroll) return;
    const withCard = !pollMode && cardShownRef.current;
    if (reroll.ready && !withCard) {
      setStatus(null);
      showResult(reroll, 'Article regenerated');
    } else if (reroll.error && pollMode) {
      setStatus(reroll.error);
      dismissTask(reroll.key);
    } else if (pollMode && !reroll.ready) {
      setStatus(REROLL_RUNNING);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reroll?.key, reroll?.ready, reroll?.error, pollMode]);

  const showCard = Boolean(reroll) && !pollMode && (!reroll.ready || cardShownRef.current);
  if (showCard) cardShownRef.current = true;
  if (!reroll) cardShownRef.current = false;
  const card = showCard ? (
    <div className="reroll-card">
      <CaseBuilder
        key={reroll.key + reroll.startedAt}
        stage={reroll.stage}
        found={reroll.found}
        ready={reroll.ready}
        startedAt={reroll.startedAt}
        foundAt={reroll.foundAt}
        seed={reroll.startedAt}
        totalMs={REROLL_TOTAL_MS}
        failed={reroll.error}
        onRetry={() => startReroll(article)}
        onVerdict={() => {
          const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
          setTimeout(() => {
            cardShownRef.current = false;
            showResult(reroll, 'Article regenerated');
          }, reduce ? 300 : VERDICT_MS);
        }}
      />
    </div>
  ) : null;

  const busy = Boolean((reroll && !reroll.ready && !reroll.error) || (retitle && !retitle.ready && !retitle.error));
  return {
    card,
    busy,
    busyLabel: retitle && !retitle.ready ? 'Writing a new title…' : 'Regenerating…',
    startWhole: () => {
      setStatus(null);
      startReroll(article);
    },
    startTitle: () => startRetitle(article),
  };
}

export function ArticlePage() {
  const { id } = useParams();
  const location = useLocation();
  const { user } = useAuth();
  const navigate = useNavigate();
  const { data, error, setData, reload } = useApi(`/api/articles/${id}`);
  const article = data?.article ?? null;
  const setArticle = (update) => setData((prev) => (prev?.article ? { ...prev, article: update(prev.article) } : prev));
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [showReportModal, setShowReportModal] = useState(false);
  const [status, setStatus] = useState(null);
  const rerolls = useRerolls(article, { setArticle, setStatus, reload });
  // A failed load is tried again a few times before giving up: a blip (say,
  // the server switching over during a deploy) shouldn't strand the reader,
  // and an article that has only just been made may take a moment to show.
  // Only a real 404 says "not found", and only once retrying is over.
  const justGenerated = location.state?.justGenerated === true;
  const [retry, setRetry] = useState({ id, n: 0 });
  const retries = retry.id === id ? retry.n : 0;
  const retrying = Boolean(error) && (error.status !== 404 || justGenerated) && retries < MAX_RETRIES;
  useEffect(() => {
    if (!retrying) return undefined;
    const timer = window.setTimeout(() => {
      setRetry({ id, n: retries + 1 });
      reload();
    }, 700 * (retries + 1));
    return () => window.clearTimeout(timer);
  }, [retrying, retries, id, reload]);
  // Rendered pages set the tab's title themselves; the server's covers only the first page opened.
  const headline = article?.articleData?.headline;
  useEffect(() => {
    if (headline) document.title = `${headline} | imright.com`;
    return () => {
      document.title = 'imright.com';
    };
  }, [headline]);
  // Opened from a card: its headline, to start the page with while the rest loads.
  const preview = location.state?.preview?.id === id && location.state.preview.headline ? location.state.preview : null;
  // The body keeps its place (and its animation) when the article arrives
  // after the preview; only a rewrite (a new updatedAt) starts it afresh.
  const [firstVersion, setFirstVersion] = useState(null);
  useEffect(() => {
    if (article && firstVersion === null) setFirstVersion(article.updatedAt);
  }, [article, firstVersion]);
  // More of an article that's still being written: the same page carries on, nothing starts afresh.
  useRestOfArticle(article, (latest) => {
    setFirstVersion(latest.updatedAt);
    setArticle((a) => ({ ...a, articleData: latest.articleData, updatedAt: latest.updatedAt }));
  });

  // Recorded once the article's loaded, keyed off the same anonymous visitor
  // cookie every page already sets — deduped server-side, so reopening this
  // same page later in the same browser doesn't recount (see the backend's
  // articleViews docstring). Not gated on login/guest status: a view counts
  // for anyone, including a visitor with no account/guest identity at all.
  useEffect(() => {
    if (!article) return undefined;
    let cancelled = false;
    api
      .post(`/api/articles/${article.id}/view`)
      .then((result) => {
        if (!cancelled && typeof result?.viewCount === 'number') {
          setArticle((a) => ({ ...a, viewCount: result.viewCount }));
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [article?.id]);

  if (error && !retrying) {
    if (error.status === 404) return <NotFound>Article not found.</NotFound>;
    return <p className="empty-state">Couldn&apos;t load this article. Try refreshing.</p>;
  }
  if (!article && preview) {
    return (
      <div className="article-page">
        <div className="article-card-surface">
          <ArticleBody key="first" articleId={id} articleData={{ headline: preview.headline }} claim={preview.claim || null} loading />
        </div>
      </div>
    );
  }
  if (!article) return <SkeletonArticle />;

  const isOwner = user?.id === article.ownerUserId;
  const mayReroll = isOwner || Boolean(user?.isAdmin);
  const writing = article.articleData?.writing === true;
  const isNew = Date.now() - new Date(article.createdAt).getTime() < COUNTERARGUMENT_WAIT_MS;

  const authorName = isOwner ? 'You' : article.ownerDisplayName || 'Anonymous';
  const authorLink = !isOwner && article.ownerUsername ? `/u/${article.ownerUsername}` : null;
  const avatar = (
    <span className="author-avatar" aria-hidden="true">
      {authorName.trim().charAt(0).toUpperCase() || '?'}
    </span>
  );

  const header = (
    <>
      <div className="article-byline">
        {authorLink ? (
          <Link to={authorLink} className="author-avatar-link" tabIndex={-1}>
            {avatar}
          </Link>
        ) : (
          avatar
        )}
        <div className="article-byline-text">
          <span className="article-author">{authorLink ? <Link to={authorLink}>{authorName}</Link> : authorName}</span>
          <span className="article-byline-meta">
            <GeneratedAt createdAt={article.createdAt} />
            {!writing && <ReadTime articleData={article.articleData} />}
            {isOwner && (
              <>
                <span className="byline-dot" aria-hidden="true">
                  ·
                </span>
                <VisibilityToggle
                  articleId={article.id}
                  initialIsPublic={article.isPublic}
                  onChange={(isPublic) => setArticle((a) => ({ ...a, isPublic }))}
                />
              </>
            )}
          </span>
        </div>
      </div>
      <div className="engage-bar" role="toolbar" aria-label="Article actions">
        <div className="engage-group">
          <LikeButton articleId={article.id} initialLiked={article.likedByViewer} initialCount={article.likeCount} />
          <button
            type="button"
            className="engage-btn engage-comments"
            onClick={() => {
              document.getElementById('comments')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
              document.querySelector('.comment-composer textarea')?.focus({ preventScroll: true });
            }}
            aria-label={`Comments (${article.commentCount})`}
            title="Comments"
          >
            <span className="engage-icon">
              <Icon name="comment" />
            </span>
            <span className="engage-count">{formatCount(article.commentCount)}</span>
          </button>
          <span className="engage-btn engage-views" aria-label={`${article.viewCount} ${article.viewCount === 1 ? 'view' : 'views'}`} title="Views">
            <span className="engage-icon">
              <Icon name="views" />
            </span>
            <span className="engage-count">{formatCount(article.viewCount)}</span>
          </span>
        </div>
        <div className="engage-group">
          {mayReroll && !writing && (
            <RegenerateButton
              article={article}
              busy={rerolls.busy}
              busyLabel={rerolls.busyLabel}
              onWhole={rerolls.startWhole}
              onTitle={rerolls.startTitle}
            />
          )}
          <BookmarkButton articleId={article.id} />
          <ShareButton title={article.articleData?.headline} />
          <ArticleMenu
            article={article}
            isOwner={isOwner}
            isAdmin={Boolean(user?.isAdmin)}
            onDelete={() => setShowDeleteModal(true)}
            onReport={() => setShowReportModal(true)}
            onListingChange={(listing) => setArticle((a) => ({ ...a, ...listing }))}
          />
        </div>
      </div>
      {status && (
        <p className="article-status" role="status">
          {status}
        </p>
      )}
      {rerolls.card}
    </>
  );

  return (
    <div className="article-page">
      <div className="article-card-surface">
        <ArticleBody
          key={firstVersion === null || article.updatedAt === firstVersion ? 'first' : article.updatedAt}
          articleId={article.id}
          articleData={article.articleData}
          claim={article.claimText}
          pollForCounterarguments={(justGenerated || isNew) && !article.articleData?.writing}
          header={header}
        />
      </div>
      {!writing && <CommentSection articleId={article.id} />}
      {showDeleteModal && (
        <DeleteArticleModal
          article={article}
          onClose={() => setShowDeleteModal(false)}
          onDeleted={() => navigate(isOwner ? '/history' : '/')}
        />
      )}
      {showReportModal && <ReportArticleModal articleId={article.id} onClose={() => setShowReportModal(false)} />}
    </div>
  );
}
