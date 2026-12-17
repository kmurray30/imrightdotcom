import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../api/client.js';
import { SkeletonCards } from '../ui/Skeleton.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import { ArticleCard } from './ArticleCard.jsx';
import { useCardBoot } from './useCardBoot.js';

const PAGE_SIZE = 30;

/** One random seed per feed *load* (tab switch / explicit refresh), reused
 * across pagination within that load — see the plan's Discover Feed Ranking
 * section for why: a fresh random() per page request breaks pagination
 * (duplicate/skipped rows), while a stable seed keeps one scroll session
 * consistent and only reshuffles between separate loads. */
function newSeed() {
  return crypto.randomUUID();
}

/** The first load's seed: the one index.html already fetched the feed with, if it did. */
function firstSeed() {
  const seed = typeof window !== 'undefined' ? window.__imrightDiscoverSeed : null;
  if (seed) {
    delete window.__imrightDiscoverSeed;
    return seed;
  }
  return newSeed();
}

const SORT_OPTIONS = [
  { value: 'new', label: 'Newest' },
  { value: 'popular', label: 'Popular' },
  { value: 'algo', label: 'Algo' },
];

/** `boot`: build the feed in like an article page (glitch-text skins), once
 * `ready` (the home title has finished typing). `onBooted` is called once
 * the cards on screen have finished. See useCardBoot. */
export function DiscoverFeed({ boot = false, ready = true, onBooted }) {
  const { isGuest } = useAuth();
  const [tab, setTab] = useState('discover');
  const [sort, setSort] = useState('new');
  const [sortMenuOpen, setSortMenuOpen] = useState(false);
  const sortMenuRef = useRef(null);
  const [query, setQuery] = useState('');
  const [activeQuery, setActiveQuery] = useState('');
  const [seed, setSeed] = useState(firstSeed);
  const feedRef = useRef(null);
  const [articles, setArticles] = useState([]);
  const [cursor, setCursor] = useState(0);
  const [hasMore, setHasMore] = useState(true);
  // True from the start: the first load begins right after the first render.
  const [isLoading, setIsLoading] = useState(true);
  // Bumped each time the list is replaced (tab, sort, search, reshuffle):
  // a response from an older generation, e.g. the Discover page that
  // arrives after a fast switch to Following, is dropped.
  const generationRef = useRef(0);

  useEffect(() => {
    if (!sortMenuOpen) return undefined;
    function handleClickOutside(event) {
      if (sortMenuRef.current && !sortMenuRef.current.contains(event.target)) setSortMenuOpen(false);
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [sortMenuOpen]);

  const load = useCallback(
    async (nextCursor, replace) => {
      if (replace) generationRef.current += 1;
      const generation = generationRef.current;
      setIsLoading(true);
      try {
        let data;
        if (activeQuery) {
          data = await api.get(`/api/discover/search?q=${encodeURIComponent(activeQuery)}&cursor=${nextCursor}`);
        } else if (tab === 'following') {
          data = await api.get(`/api/discover/following?cursor=${nextCursor}`);
        } else {
          data = await api.get(`/api/discover?seed=${seed}&sort=${sort}&cursor=${nextCursor}`);
        }
        if (generation !== generationRef.current) return;
        const rows = data?.articles ?? [];
        setArticles((prev) => (replace ? rows : [...prev, ...rows]));
        setHasMore(rows.length === PAGE_SIZE);
        setCursor(nextCursor + rows.length);
      } catch {
        if (generation !== generationRef.current) return;
        if (replace) setArticles([]);
        setHasMore(false);
      } finally {
        if (generation === generationRef.current) setIsLoading(false);
      }
    },
    [tab, seed, sort, activeQuery]
  );

  useEffect(() => {
    load(0, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, seed, sort, activeQuery]);

  function switchTab(nextTab) {
    if (nextTab === tab) return;
    setTab(nextTab);
    setSeed(newSeed());
    setActiveQuery('');
    setQuery('');
  }

  function changeSort(nextSort) {
    setSortMenuOpen(false);
    if (nextSort === sort) return;
    setSort(nextSort);
    // A fresh seed so "Algo"'s jitter reshuffles right away instead of
    // reusing whatever the feed happened to load with earlier.
    setSeed(newSeed());
  }

  function handleSearchSubmit(event) {
    event.preventDefault();
    setActiveQuery(query.trim());
  }

  useCardBoot(feedRef, { enabled: boot, ready, loaded: !isLoading, cardsKey: articles, onSettled: onBooted });

  return (
    <section className="discover-feed" ref={feedRef} data-boot={boot ? (ready ? 'go' : 'wait') : undefined}>
      <div className="discover-tabs">
        <button type="button" className={tab === 'discover' ? 'is-active' : ''} onClick={() => switchTab('discover')}>
          Discover
        </button>
        <button
          type="button"
          className={tab === 'following' ? 'is-active' : ''}
          onClick={() => switchTab('following')}
          disabled={isGuest}
          title={isGuest ? 'Sign up to follow people and see their articles here' : undefined}
        >
          Following
        </button>
      </div>
      {isGuest && tab === 'following' && (
        <p className="guest-prompt-inline">Sign up to follow people and see their articles here.</p>
      )}

      <form className="discover-search" onSubmit={handleSearchSubmit}>
        {tab === 'discover' && !activeQuery && (
          <div className="discover-sort" ref={sortMenuRef}>
            <button
              type="button"
              className="discover-sort-toggle"
              aria-haspopup="true"
              aria-expanded={sortMenuOpen}
              aria-label={`Sort: ${SORT_OPTIONS.find((o) => o.value === sort)?.label}`}
              title={`Sort: ${SORT_OPTIONS.find((o) => o.value === sort)?.label}`}
              onClick={() => setSortMenuOpen((open) => !open)}
            >
              ↕
            </button>
            {sortMenuOpen && (
              <div className="discover-sort-menu" role="radiogroup" aria-label="Sort Discover feed">
                {SORT_OPTIONS.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    role="radio"
                    aria-checked={sort === option.value}
                    className={sort === option.value ? 'is-active' : ''}
                    onClick={() => changeSort(option.value)}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search public articles..."
          aria-label="Search public articles"
        />
        <button type="submit">Search</button>
        {activeQuery && (
          <button
            type="button"
            onClick={() => {
              setActiveQuery('');
              setQuery('');
            }}
          >
            Clear
          </button>
        )}
      </form>

      {isLoading && articles.length === 0 ? (
        <SkeletonCards />
      ) : (
        <div className="article-grid">
          {articles.map((article) => (
            <ArticleCard key={article.id} article={article} />
          ))}
        </div>
      )}
      {!isLoading && articles.length === 0 && <p className="empty-state">Nothing here yet.</p>}
      {hasMore && articles.length > 0 && (
        <button type="button" disabled={isLoading} onClick={() => load(cursor, false)} className="load-more">
          {isLoading ? 'Loading…' : 'Load more'}
        </button>
      )}
    </section>
  );
}
