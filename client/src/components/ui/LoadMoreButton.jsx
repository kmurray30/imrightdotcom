/** The "Load more" button under a paged list (same look as Discover's). */
export function LoadMoreButton({ list }) {
  if (!list.hasMore) return null;
  return (
    <button type="button" className="load-more" disabled={list.loadingMore} onClick={list.loadMore}>
      {list.loadingMore ? 'Loading…' : 'Load more'}
    </button>
  );
}
