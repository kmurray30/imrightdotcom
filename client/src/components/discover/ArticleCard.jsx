import { Link } from 'react-router-dom';
import { imageUrl, PhotoFrame } from '../article/ArticleImages.jsx';

function slugForUrl(claimText) {
  return (claimText || '')
    .toLowerCase()
    .trim()
    .replace(/\s+/g, '-')
    .replace(/[^a-z0-9-]/g, '')
    .slice(0, 60);
}

/** `article` is a list row from the API (Discover, Following, search,
 * Profile, Bookmarks): counts plus `headline`, `imageSlug` and `heroImage`,
 * not the whole article. */
export function ArticleCard({ article }) {
  const headline = article.headline || article.claimText;
  const slug = slugForUrl(article.claimText);
  const heroFilename = article.heroImage;
  const imageSlug = article.imageSlug;

  return (
    <Link
      to={`/a/${article.id}${slug ? `/${slug}` : ''}`}
      className="article-card"
      data-article-id={article.id}
      // The article page starts typing this headline while the rest loads.
      state={{ preview: { id: article.id, headline, claim: article.claimText } }}
    >
      {heroFilename && imageSlug && (
        <PhotoFrame kind="thumbnail">
          <img className="article-card-thumbnail" src={imageUrl(imageSlug, heroFilename)} alt="" loading="lazy" />
        </PhotoFrame>
      )}
      <h3>{headline}</h3>
      <p className="article-card-byline">by {article.displayName || 'Anonymous'}</p>
      <div className="article-card-stats">
        <span>♥ {article.likeCount}</span>
        <span>👁 {article.viewCount}</span>
        <span>💬 {article.commentCount}</span>
      </div>
    </Link>
  );
}
