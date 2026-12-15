import { useEffect, useMemo, useState } from 'react';
import { api } from '../../api/client.js';

/**
 * The article's citations with dead links healed (see the server's link-cache.js): a link known to
 * be dead points at its archive copy instead, or has no link when there is none, so its text shows
 * unlinked. The saved links show until the answer arrives, and stay if the request fails. Asking
 * also has the server check the page's unchecked or stale links in the background.
 */
export function useHealedCitations(citations) {
  const [deadLinks, setDeadLinks] = useState(null);
  const urlsKey = [...new Set(citations.map((citation) => citation.link).filter(Boolean))].join('\n');

  useEffect(() => {
    if (!urlsKey) return undefined;
    let cancelled = false;
    api
      .post('/api/link-status', { urls: urlsKey.split('\n') })
      .then((answer) => {
        if (!cancelled) setDeadLinks(answer);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [urlsKey]);

  return useMemo(() => {
    if (!deadLinks) return citations;
    return citations.map((citation) =>
      citation.link && Object.hasOwn(deadLinks, citation.link)
        ? { ...citation, link: deadLinks[citation.link] ?? citation.archiveLink ?? null }
        : citation
    );
  }, [citations, deadLinks]);
}
