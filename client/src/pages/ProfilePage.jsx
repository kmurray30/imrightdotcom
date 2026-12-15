import { useParams } from 'react-router-dom';
import { useApi } from '../hooks/useApi.js';
import { usePagedList } from '../hooks/usePagedList.js';
import { FollowButton } from '../components/social/FollowButton.jsx';
import { ArticleCard } from '../components/discover/ArticleCard.jsx';
import { LoadMoreButton } from '../components/ui/LoadMoreButton.jsx';
import { SkeletonCards, SkeletonHeading } from '../components/ui/Skeleton.jsx';

export function ProfilePage() {
  const { username } = useParams();
  // Both keyed by URL, so going from one profile to another starts over at
  // "Loading…" instead of showing the previous user's page.
  const { data, error } = useApi(`/api/users/by-username/${encodeURIComponent(username)}`);
  const profileUser = data?.user ?? null;
  const list = usePagedList(profileUser ? `/api/users/${profileUser.id}/articles` : null);
  const articles = list.items;

  if (error) return <p className="empty-state">No such user.</p>;
  if (!profileUser) {
    return (
      <div className="profile-page">
        <SkeletonHeading />
        <SkeletonCards />
      </div>
    );
  }

  return (
    <div className="profile-page">
      <div className="profile-header">
        <h1>{profileUser.displayName}</h1>
        <p className="profile-username">@{profileUser.username}</p>
        <FollowButton key={profileUser.id} userId={profileUser.id} initialFollowing={profileUser.followedByViewer} />
      </div>
      {list.isLoading ? (
        <SkeletonCards />
      ) : (
        <div className="article-grid">
          {articles.map((article) => (
            <ArticleCard key={article.id} article={{ ...article, displayName: profileUser.displayName }} />
          ))}
        </div>
      )}
      {!list.isLoading && articles.length === 0 && <p className="empty-state">No public articles yet.</p>}
      <LoadMoreButton list={list} />
    </div>
  );
}
