/**
 * Placeholders shaped like the content that is on its way, shown while it loads instead of a
 * blank page or "Loading…". They use the real layout classes (article-grid, article-card,
 * article-card-surface, …), so every skin styles them like the real thing.
 *
 * index.html has static copies of the home and article skeletons, painted before the app's script
 * has loaded: keep the two in step.
 */

// Varied line widths, so a column of placeholders reads as text rather than as bars.
const WIDTHS = ['92%', '78%', '85%', '64%', '88%', '71%'];

export function SkeletonLines({ count, offset = 0, className = 'skeleton-line' }) {
  return Array.from({ length: count }, (_, index) => (
    <span key={index} className={`skeleton ${className}`} style={{ width: WIDTHS[(index + offset) % WIDTHS.length] }} />
  ));
}

/** A grid of article cards, as in Discover, profiles and bookmarks. */
export function SkeletonCards({ count = 6 }) {
  return (
    <div className="article-grid is-skeleton" aria-busy="true" aria-label="Loading articles">
      {Array.from({ length: count }, (_, index) => (
        <div key={index} className="article-card skeleton-card" aria-hidden="true">
          <span className="skeleton skeleton-thumb" />
          <SkeletonLines count={2} offset={index} className="skeleton-line skeleton-heading" />
          <span className="skeleton skeleton-line skeleton-short" />
        </div>
      ))}
    </div>
  );
}

/** The article page: byline, buttons, headline, hero image and paragraphs. */
export function SkeletonArticle() {
  return (
    <div className="article-page" aria-busy="true" aria-label="Loading article">
      <div className="article-card-surface skeleton-article" aria-hidden="true">
        <span className="skeleton skeleton-line skeleton-shorter" />
        <SkeletonLines count={2} className="skeleton-line skeleton-headline" />
        <div className="skeleton-author">
          <span className="skeleton skeleton-avatar" />
          <div>
            <span className="skeleton skeleton-line" style={{ width: '7rem' }} />
            <span className="skeleton skeleton-line" style={{ width: '13rem' }} />
          </div>
        </div>
        <div className="skeleton-engage" />
        <span className="skeleton skeleton-hero" />
        <SkeletonLines count={5} />
        <SkeletonLines count={4} offset={2} />
      </div>
    </div>
  );
}

/** Rows of a plain list, such as the history page's. */
export function SkeletonRows({ count = 6 }) {
  return (
    <ul className="history-list is-skeleton" aria-busy="true" aria-label="Loading">
      {Array.from({ length: count }, (_, index) => (
        <li key={index} aria-hidden="true">
          <span className="skeleton skeleton-line" style={{ width: WIDTHS[index % WIDTHS.length], maxWidth: '28rem' }} />
        </li>
      ))}
    </ul>
  );
}

/** A page heading and subtitle. */
export function SkeletonHeading() {
  return (
    <div className="skeleton-heading-block" aria-hidden="true">
      <span className="skeleton skeleton-line skeleton-title" />
      <span className="skeleton skeleton-line skeleton-short" />
    </div>
  );
}
