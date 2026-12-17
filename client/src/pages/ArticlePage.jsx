import { useEffect, useState } from 'react';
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
import { DeleteArticleModal } from '../components/article/DeleteArticleModal.jsx';
import { LikeButton } from '../components/social/LikeButton.jsx';
import { BookmarkButton } from '../components/social/BookmarkButton.jsx';
import { CommentSection } from '../components/social/CommentSection.jsx';

// The counterarguments (the RealityCheck antivirus alerts) arrive a little after a new article opens, so
// only an article this new (or one we just opened from a finished run) is
// worth polling for them.
const COUNTERARGUMENT_WAIT_MS = 10 * 60 * 1000;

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

export function ArticlePage() {
  const { id } = useParams();
  const location = useLocation();
  const { user } = useAuth();
  const navigate = useNavigate();
  const { data, error, setData, reload } = useApi(`/api/articles/${id}`);
  const article = data?.article ?? null;
  const setArticle = (update) => setData((prev) => (prev?.article ? { ...prev, article: update(prev.article) } : prev));
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [status, setStatus] = useState(null);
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
  // Opened from a card: its headline, to start the page with while the rest loads.
  const preview = location.state?.preview?.id === id && location.state.preview.headline ? location.state.preview : null;
  // The body keeps its place (and its animation) when the article arrives
  // after the preview; only a rewrite (a new updatedAt) starts it afresh.
  const [firstVersion, setFirstVersion] = useState(null);
  useEffect(() => {
    if (article && firstVersion === null) setFirstVersion(article.updatedAt);
  }, [article, firstVersion]);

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
    return (
      <p className="empty-state">
        {error.status === 404 ? 'Article not found.' : "Couldn't load this article. Try refreshing."}
      </p>
    );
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
            <ReadTime articleData={article.articleData} />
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
          {user?.isAdmin && (
            <RegenerateButton article={article} onRegenerated={(latest) => setArticle(() => latest)} onStatus={setStatus} />
          )}
          <BookmarkButton articleId={article.id} />
          <ShareButton title={article.articleData?.headline} />
          <ArticleMenu
            article={article}
            isOwner={isOwner}
            isAdmin={Boolean(user?.isAdmin)}
            onDelete={() => setShowDeleteModal(true)}
            onListingChange={(listing) => setArticle((a) => ({ ...a, ...listing }))}
          />
        </div>
      </div>
      {status && (
        <p className="article-status" role="status">
          {status}
        </p>
      )}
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
          pollForCounterarguments={justGenerated || isNew}
          header={header}
        />
      </div>
      <CommentSection articleId={article.id} />
      {showDeleteModal && (
        <DeleteArticleModal
          article={article}
          onClose={() => setShowDeleteModal(false)}
          onDeleted={() => navigate('/history')}
        />
      )}
    </div>
  );
}
