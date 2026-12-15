import { useState } from 'react';
import { Link } from 'react-router-dom';
import { usePagedList } from '../hooks/usePagedList.js';
import { DeleteArticleModal } from '../components/article/DeleteArticleModal.jsx';
import { LoadMoreButton } from '../components/ui/LoadMoreButton.jsx';
import { SkeletonRows } from '../components/ui/Skeleton.jsx';

/** Guest-ok: a guest's own history is visible to them regardless of
 * visibility, same as a real account's (requirement 2). */
export function HistoryPage() {
  const list = usePagedList('/api/me/articles');
  const articles = list.items;
  const [deletingArticle, setDeletingArticle] = useState(null);

  return (
    <div className="history-page">
      <h1>Your history</h1>
      <p className="page-subtitle">Every article you've generated, whether public or private.</p>
      {!list.isLoading && articles.length === 0 && <p className="empty-state">Nothing yet — try the idea input on the home page.</p>}
      {list.isLoading ? (
        <SkeletonRows />
      ) : (
        <ul className="history-list">
          {articles.map((article) => (
            <li key={article.id}>
              <Link to={`/a/${article.id}`}>{article.headline || article.claimText}</Link>
              <span className="history-list-right">
                <span className={`visibility-badge ${article.isPublic ? 'is-public' : 'is-private'}`}>
                  {article.isPublic ? 'Public' : 'Private'}
                </span>
                <button type="button" className="delete-article-trigger" onClick={() => setDeletingArticle(article)}>
                  Delete
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}
      <LoadMoreButton list={list} />
      {deletingArticle && (
        <DeleteArticleModal
          article={deletingArticle}
          onClose={() => setDeletingArticle(null)}
          onDeleted={() => {
            list.removeItem(deletingArticle.id);
            setDeletingArticle(null);
          }}
        />
      )}
    </div>
  );
}
