import { useEffect, useRef, useState } from 'react';
import { api } from '../../api/client.js';
import { Icon } from '../ui/Icon.jsx';
import { Modal } from '../ui/Modal.jsx';
import { showToast } from '../ui/Toast.jsx';

const POLL_MS = 4000;

/** Admin: make the whole article again from its claim with today's pipeline (the old version is
 * archived on the server), or just write it a new title. Asks which in a dialog; then waits for the
 * new version and shows it. */
export function RegenerateButton({ article, onRegenerated, onStatus }) {
  const [running, setRunning] = useState(article.regeneration?.status === 'running');
  const [confirming, setConfirming] = useState(false);
  const [retitling, setRetitling] = useState(false);
  const updatedAt = useRef(article.updatedAt);
  const callbacks = useRef({ onRegenerated, onStatus });
  callbacks.current = { onRegenerated, onStatus };

  useEffect(() => {
    if (article.regeneration?.status === 'failed') callbacks.current.onStatus?.(`The last regenerate failed: ${article.regeneration.error ?? 'unknown error'}`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!running) return undefined;
    callbacks.current.onStatus?.(
      'Regenerating. It runs on the server, so you can leave this page: the new version replaces this one in a minute or two.'
    );
    let cancelled = false;
    const timer = setInterval(async () => {
      try {
        const { article: latest } = await api.get(`/api/articles/${article.id}`);
        if (cancelled) return;
        if (latest.regeneration?.status === 'failed') {
          setRunning(false);
          callbacks.current.onStatus?.(`Regenerate failed: ${latest.regeneration.error || 'unknown error'}`);
        } else if (!latest.regeneration && latest.updatedAt !== updatedAt.current) {
          updatedAt.current = latest.updatedAt;
          setRunning(false);
          callbacks.current.onStatus?.(null);
          callbacks.current.onRegenerated(latest);
          showToast('Article regenerated');
        }
      } catch {
        // Try again at the next tick.
      }
    }, POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [running, article.id]);

  async function start() {
    setConfirming(false);
    updatedAt.current = article.updatedAt;
    setRunning(true);
    try {
      await api.post(`/api/articles/${article.id}/regenerate`);
    } catch (err) {
      setRunning(false);
      callbacks.current.onStatus?.(`Could not start regenerating: ${err.code ?? err.message}`);
    }
  }

  async function retitle() {
    setConfirming(false);
    setRetitling(true);
    callbacks.current.onStatus?.('Writing a new title…');
    try {
      const { article: latest } = await api.post(`/api/articles/${article.id}/regenerate-headline`);
      updatedAt.current = latest.updatedAt;
      callbacks.current.onStatus?.(null);
      callbacks.current.onRegenerated(latest);
      showToast('New title');
    } catch (err) {
      const code = err.code ?? err.message;
      callbacks.current.onStatus?.(
        code === 'no_headline' ? 'The model wouldn’t write a title for this one. The old title stays.' : `Could not write a new title: ${code}`
      );
    } finally {
      setRetitling(false);
    }
  }

  const busy = running || retitling;
  const busyLabel = running ? 'Regenerating…' : 'Writing a new title…';

  return (
    <>
      <button
        type="button"
        className={`engage-btn engage-icon-only regenerate-button${busy ? ' is-running' : ''}`}
        onClick={() => setConfirming(true)}
        disabled={busy}
        aria-label={busy ? busyLabel : 'Regenerate article'}
        title={busy ? busyLabel : 'Regenerate article or title (admin)'}
      >
        <span className="engage-icon">
          <Icon name="regenerate" />
        </span>
      </button>
      {confirming && (
        <Modal onClose={() => setConfirming(false)} className="confirm-modal">
          <h3>Regenerate this article?</h3>
          <p>
            <strong>Whole article:</strong> written again from the claim <q>{article.claimText}</q> with today&rsquo;s
            pipeline: new headline, text, sources and pictures. Likes and comments stay, and the current version is
            archived. It runs on the server: you can leave the page while it does.
          </p>
          <p>
            <strong>Just the title:</strong> a new clickbait title for the article as it is, in about 15 seconds.
          </p>
          <div className="delete-modal-actions">
            <button type="button" onClick={() => setConfirming(false)}>
              Cancel
            </button>
            <button type="button" onClick={retitle}>
              Just the title
            </button>
            <button type="button" className="button-primary" onClick={start} autoFocus>
              Whole article
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}
