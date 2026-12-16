import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { api } from '../api/client.js';
import { useApi } from '../hooks/useApi.js';
import { useAuth } from '../context/AuthContext.jsx';
import { ArticleBody } from '../components/article/ArticleBody.jsx';
import { VisibilityToggle } from '../components/article/VisibilityToggle.jsx';
import { ListingToggle } from '../components/article/ListingToggle.jsx';
import { RegenerateButton } from '../components/article/RegenerateButton.jsx';
import { SkeletonArticle } from '../components/ui/Skeleton.jsx';
import { ShareButton } from '../components/article/ShareButton.jsx';
import { DeleteArticleModal } from '../components/article/DeleteArticleModal.jsx';
import { LikeButton } from '../components/social/LikeButton.jsx';
import { BookmarkButton } from '../components/social/BookmarkButton.jsx';
import { CommentSection } from '../components/social/CommentSection.jsx';

// Bunky's counterarguments arrive a little after a new article opens, so
// only an article this new (or one we just opened from a finished run) is
// worth polling for them.
const COUNTERARGUMENT_WAIT_MS = 10 * 60 * 1000;

/** When the claim was made, in the reader's time zone. Rewrites of the article keep it. */
function GeneratedAt({ createdAt }) {
  const date = new Date(createdAt);
  if (!createdAt || Number.isNaN(date.getTime())) return null;
  return (
    <>
      {' · '}
      <time className="article-generated-at" dateTime={date.toISOString()}>
        {date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}
      </time>
    </>
  );
}

export function ArticlePage() {
  const { id } = useParams();
  const location = useLocation();
  const { user } = useAuth();
  const navigate = useNavigate();
  const { data, error, setData } = useApi(`/api/articles/${id}`);
  const article = data?.article ?? null;
  const setArticle = (update) => setData((prev) => (prev?.article ? { ...prev, article: update(prev.article) } : prev));
  const [showDeleteModal, setShowDeleteModal] = useState(false);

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

  if (error) return <p className="empty-state">Article not found.</p>;
  if (!article) return <SkeletonArticle />;

  const isOwner = user?.id === article.ownerUserId;
  const justGenerated = location.state?.justGenerated === true;
  const isNew = Date.now() - new Date(article.createdAt).getTime() < COUNTERARGUMENT_WAIT_MS;

  return (
    <div className="article-page">
      <div className="article-card-surface">
        {user?.isAdmin && (
          <div className="admin-tools" aria-label="Admin tools">
            <span className="admin-tools-label">Admin</span>
            <RegenerateButton article={article} onRegenerated={(latest) => setArticle(() => latest)} />
            <ListingToggle article={article} onChange={(listing) => setArticle((a) => ({ ...a, ...listing }))} />
            <a className="admin-debug-link" href={`/api/articles/${article.id}/debug`} target="_blank" rel="noopener noreferrer">
              View debug
            </a>
            <Link className="workshop-debug-link" to={`/workshop?sourceArticleId=${article.id}`}>
              Open in Workshop
            </Link>
          </div>
        )}
        <div className="article-meta">
          <p className="article-byline">
            by{' '}
            {isOwner ? (
              'you'
            ) : article.ownerUsername ? (
              <Link to={`/u/${article.ownerUsername}`}>{article.ownerDisplayName}</Link>
            ) : (
              article.ownerDisplayName || 'Anonymous'
            )}
            <GeneratedAt createdAt={article.createdAt} />
          </p>
          <div className="article-stats">
            <span>♥ {article.likeCount}</span>
            <span>👁 {article.viewCount}</span>
            <span>💬 {article.commentCount}</span>
            <span>🔖 {article.bookmarkCount}</span>
          </div>
        </div>
        {article.claimText && (
          <p className="article-claim">
            Claim: “{article.claimText}”
          </p>
        )}
        <div className="article-actions">
          <div className="article-actions-social">
            <LikeButton articleId={article.id} initialLiked={article.likedByViewer} initialCount={article.likeCount} />
            <BookmarkButton articleId={article.id} />
            <ShareButton />
          </div>
          {isOwner && (
            <VisibilityToggle
              articleId={article.id}
              initialIsPublic={article.isPublic}
              onChange={(isPublic) => setArticle((a) => ({ ...a, isPublic }))}
            />
          )}
        </div>
        <ArticleBody
          key={article.updatedAt}
          articleId={article.id}
          articleData={article.articleData}
          pollForCounterarguments={justGenerated || isNew}
        />
        {isOwner && (
          <button type="button" className="delete-article-trigger" onClick={() => setShowDeleteModal(true)}>
            Delete this article
          </button>
        )}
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
