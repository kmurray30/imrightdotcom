import { useApi } from '../hooks/useApi.js';
import { usePagedList } from '../hooks/usePagedList.js';
import { ArticleCard } from '../components/discover/ArticleCard.jsx';
import { LoadMoreButton } from '../components/ui/LoadMoreButton.jsx';

function BookmarkFolder({ folder }) {
  const list = usePagedList(`/api/bookmark-folders/${folder.id}/articles`);
  return (
    <li>
      <span className="bookmark-folder-name">{folder.name}</span>
      {list.isLoading ? (
        <p className="bookmark-folder-note">Loading…</p>
      ) : list.items.length === 0 ? (
        <p className="bookmark-folder-note">Nothing saved here.</p>
      ) : (
        <div className="article-grid">
          {list.items.map((article) => (
            <ArticleCard key={article.id} article={article} />
          ))}
        </div>
      )}
      <LoadMoreButton list={list} />
    </li>
  );
}

export function BookmarksPage() {
  const { data, isLoading } = useApi('/api/bookmark-folders');
  const folders = data?.folders ?? [];

  return (
    <div className="bookmarks-page">
      <h1>Your bookmarks</h1>
      {isLoading && <p className="empty-state">Loading…</p>}
      {!isLoading && folders.length === 0 && (
        <p className="empty-state">No folders yet — bookmark an article to create one.</p>
      )}
      <ul className="folder-summary-list">
        {folders.map((folder) => (
          <BookmarkFolder key={folder.id} folder={folder} />
        ))}
      </ul>
    </div>
  );
}
