import { useCallback, useEffect, useState } from 'react';
import { api } from '../api/client.js';

/** GETs `path` and tracks the result: `{ data, error, isLoading, setData }`.
 * Pass a falsy path to skip the request (e.g. until the user is known).
 *
 * When `path` changes, data and error reset to null right away (no flash of
 * the previous path's data), and a response that arrives for a path that is
 * no longer current is dropped. `setData` updates the loaded data in place
 * (a value, or a function of the previous data), e.g. after a mutation.
 * `reload()` asks again (the current data or error stays until the answer). */
export function useApi(path) {
  const [state, setState] = useState({ path: null, data: null, error: null });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!path) return undefined;
    let cancelled = false;
    api.get(path).then(
      (data) => {
        if (!cancelled) setState({ path, data, error: null });
      },
      (error) => {
        if (!cancelled) setState({ path, data: null, error });
      }
    );
    return () => {
      cancelled = true;
    };
  }, [path, attempt]);

  const setData = useCallback((update) => {
    setState((prev) => ({ ...prev, data: typeof update === 'function' ? update(prev.data) : update }));
  }, []);

  const reload = useCallback(() => setAttempt((n) => n + 1), []);

  const isCurrent = Boolean(path) && state.path === path;
  return {
    data: isCurrent ? state.data : null,
    error: isCurrent ? state.error : null,
    isLoading: Boolean(path) && !isCurrent,
    setData,
    reload,
  };
}
