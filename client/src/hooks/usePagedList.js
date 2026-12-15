import { useEffect, useState } from 'react';
import { api } from '../api/client.js';

function withCursor(path, cursor) {
  return `${path}${path.includes('?') ? '&' : '?'}cursor=${cursor}`;
}

/** A list endpoint that pages by cursor, answering `{ articles, nextCursor }`
 * (nextCursor is null on the last page). Loads the first page of `path`
 * (skipped while path is falsy), and `loadMore()` appends the next.
 *
 * Like useApi, a new path starts over from an empty list, and responses
 * for an old path are dropped. `removeItem(id)` takes a row out and shifts
 * the cursor back one, so the next page doesn't skip the row that moved up
 * into its place. */
export function usePagedList(path) {
  const [state, setState] = useState({ path: null, items: [], nextCursor: null, error: null, loadingMore: false });

  useEffect(() => {
    if (!path) return undefined;
    let cancelled = false;
    api.get(path).then(
      (data) => {
        if (!cancelled) {
          setState({ path, items: data?.articles ?? [], nextCursor: data?.nextCursor ?? null, error: null, loadingMore: false });
        }
      },
      (error) => {
        if (!cancelled) setState({ path, items: [], nextCursor: null, error, loadingMore: false });
      }
    );
    return () => {
      cancelled = true;
    };
  }, [path]);

  const isCurrent = Boolean(path) && state.path === path;

  async function loadMore() {
    if (!isCurrent || state.nextCursor === null || state.loadingMore) return;
    const forPath = path;
    setState((prev) => ({ ...prev, loadingMore: true }));
    try {
      const data = await api.get(withCursor(forPath, state.nextCursor));
      setState((prev) => {
        if (prev.path !== forPath) return prev;
        // A row can show up twice if something new was added at the top
        // between pages (offset paging); keep the first copy.
        const seen = new Set(prev.items.map((item) => item.id));
        const added = (data?.articles ?? []).filter((item) => !seen.has(item.id));
        return { ...prev, items: [...prev.items, ...added], nextCursor: data?.nextCursor ?? null, loadingMore: false };
      });
    } catch {
      // Leave the button up to try again.
      setState((prev) => (prev.path === forPath ? { ...prev, loadingMore: false } : prev));
    }
  }

  function removeItem(id) {
    setState((prev) => ({
      ...prev,
      items: prev.items.filter((item) => item.id !== id),
      nextCursor: prev.nextCursor === null ? null : Math.max(0, prev.nextCursor - 1),
    }));
  }

  return {
    items: isCurrent ? state.items : [],
    error: isCurrent ? state.error : null,
    isLoading: Boolean(path) && !isCurrent,
    hasMore: isCurrent && state.nextCursor !== null,
    loadingMore: isCurrent && state.loadingMore,
    loadMore,
    removeItem,
  };
}
