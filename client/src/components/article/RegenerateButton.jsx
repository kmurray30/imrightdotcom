import { useEffect, useRef, useState } from 'react';
import { api } from '../../api/client.js';
import { Icon } from '../ui/Icon.jsx';

const POLL_MS = 4000;

/** Admin: make the whole article again from its claim with today's pipeline (the old version is
 * archived on the server). Asks first; then waits for the new version and shows it. */
export function RegenerateButton({ article, onRegenerated }) {
  const running = article.regeneration?.status === 'running';
  const [phase, setPhase] = useState(running ? 'running' : 'idle'); // idle | confirm | running | done
  const [error, setError] = useState(article.regeneration?.status === 'failed' ? article.regeneration.error : null);
  const updatedAt = useRef(article.updatedAt);
  const onRegeneratedRef = useRef(onRegenerated);
  onRegeneratedRef.current = onRegenerated;

  useEffect(() => {
    if (phase !== 'running') return undefined;
    let cancelled = false;
    const timer = setInterval(async () => {
      try {
        const { article: latest } = await api.get(`/api/articles/${article.id}`);
        if (cancelled) return;
        if (latest.regeneration?.status === 'failed') {
          setError(latest.regeneration.error || 'it failed');
          setPhase('idle');
        } else if (!latest.regeneration && latest.updatedAt !== updatedAt.current) {
          updatedAt.current = latest.updatedAt;
          onRegeneratedRef.current(latest);
          setPhase('done');
        }
      } catch {
        // Try again at the next tick.
      }
    }, POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [phase, article.id]);

  useEffect(() => {
    if (phase !== 'done') return undefined;
    const timer = setTimeout(() => setPhase('idle'), 4000);
    return () => clearTimeout(timer);
  }, [phase]);

  async function start() {
    setError(null);
    setPhase('running');
    updatedAt.current = article.updatedAt;
    try {
      await api.post(`/api/articles/${article.id}/regenerate`);
    } catch (err) {
      setError(err.code ?? 'Could not start it');
      setPhase('idle');
    }
  }

  if (phase === 'confirm') {
    return (
      <span className="regenerate-confirm" role="group" aria-label="Confirm regenerate">
        <span className="regenerate-question">Rewrite the whole article from its claim?</span>
        <button type="button" className="regenerate-yes" onClick={start}>
          Yes, regenerate
        </button>
        <button type="button" className="regenerate-cancel" onClick={() => setPhase('idle')}>
          Cancel
        </button>
      </span>
    );
  }

  return (
    <>
      <button
        type="button"
        className={`regenerate-button is-${phase}`}
        onClick={() => setPhase('confirm')}
        disabled={phase === 'running'}
        title="Make this article again from its claim with today's pipeline. The current version is archived."
      >
        <Icon name={phase === 'done' ? 'check' : 'regenerate'} />
        {phase === 'running' ? 'Regenerating… (a minute or two)' : phase === 'done' ? 'Regenerated' : 'Regenerate'}
      </button>
      {error && <span className="regenerate-error">Last try failed: {error}</span>}
    </>
  );
}
