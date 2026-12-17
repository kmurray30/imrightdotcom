import { useState } from 'react';
import { Icon } from '../ui/Icon.jsx';
import { Modal } from '../ui/Modal.jsx';

/** The article's owner, or an admin: make the whole article again from its claim with today's
 * pipeline (the old version is archived on the server), or just write it a new title. Asks which
 * in a dialog. Both run in the background (tasks/taskStore.js): the article page shows them, and
 * they carry on if the page is left. `busy`: one is running. */
export function RegenerateButton({ article, busy = false, busyLabel = 'Regenerating…', onWhole, onTitle }) {
  const [confirming, setConfirming] = useState(false);

  return (
    <>
      <button
        type="button"
        className={`engage-btn engage-icon-only regenerate-button${busy ? ' is-running' : ''}`}
        onClick={() => setConfirming(true)}
        disabled={busy}
        aria-label={busy ? busyLabel : 'Regenerate article'}
        title={busy ? busyLabel : 'Reroll the article or its title'}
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
            archived. It runs in the background: you can leave the page while it does.
          </p>
          <p>
            <strong>Just the title:</strong> a new clickbait title for the article as it is, in about 15 seconds.
          </p>
          <div className="delete-modal-actions">
            <button type="button" onClick={() => setConfirming(false)}>
              Cancel
            </button>
            <button
              type="button"
              onClick={() => {
                setConfirming(false);
                onTitle();
              }}
            >
              Just the title
            </button>
            <button
              type="button"
              className="button-primary"
              onClick={() => {
                setConfirming(false);
                onWhole();
              }}
              autoFocus
            >
              Whole article
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}
