import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../api/client.js';
import { Icon } from '../ui/Icon.jsx';
import { showToast } from '../ui/Toast.jsx';

/** The ⋯ menu at the end of the article's action bar: reporting it, and what only its owner
 * (delete) or an admin (Discover listing, pipeline debug, Workshop, delete) can do. */
export function ArticleMenu({ article, isOwner, isAdmin, onDelete, onReport, onListingChange }) {
  const [open, setOpen] = useState(false);
  const root = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    function onPointer(event) {
      if (!root.current?.contains(event.target)) setOpen(false);
    }
    function onKey(event) {
      if (event.key === 'Escape') setOpen(false);
    }
    document.addEventListener('pointerdown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const close = () => setOpen(false);

  return (
    <div className="article-menu" ref={root}>
      <button
        type="button"
        className="engage-btn engage-icon-only article-menu-trigger"
        onClick={() => setOpen((value) => !value)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="More options"
        title="More"
      >
        <span className="engage-icon">
          <Icon name="more" />
        </span>
      </button>
      {open && (
        <div className="menu-popover" role="menu">
          {isAdmin && <AdminItems article={article} close={close} onListingChange={onListingChange} />}
          {!isOwner && (
            <button
              type="button"
              role="menuitem"
              className="menu-item report-article-trigger"
              onClick={() => {
                close();
                onReport();
              }}
            >
              <Icon name="flag" />
              <span className="menu-item-text">Report article</span>
            </button>
          )}
          {(isOwner || isAdmin) && (
            <button
              type="button"
              role="menuitem"
              className="menu-item is-danger delete-article-trigger"
              onClick={() => {
                close();
                onDelete();
              }}
            >
              <Icon name="trash" />
              <span className="menu-item-text">Delete article</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}

const LISTING_REASON_BY = { admin: 'Admin', editor: 'Editor', reports: 'Readers' };

function AdminItems({ article, close, onListingChange }) {
  const [busy, setBusy] = useState(false);
  const listed = article.listingStatus === 'listed';
  const who = LISTING_REASON_BY[article.listingDecidedBy];
  const status =
    article.listingStatus === 'listed' ? 'On Discover' : article.listingStatus === 'hidden' ? 'Hidden from Discover' : 'Not judged yet';

  async function toggleListing() {
    setBusy(true);
    try {
      const { listing } = await api.patch(`/api/articles/${article.id}/listing`, { listed: !listed });
      onListingChange(listing);
      showToast(listing.listingStatus === 'listed' ? 'Listed on Discover' : 'Hidden from Discover');
      close();
    } catch (err) {
      showToast(`Could not change it: ${err.code ?? err.message}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <p className="menu-label">Admin</p>
      <button
        type="button"
        role="menuitem"
        className={`menu-item listing-toggle is-${article.listingStatus ?? 'pending'}`}
        onClick={toggleListing}
        disabled={busy}
      >
        <Icon name={listed ? 'hidden' : 'compass'} />
        <span className="menu-item-text">
          {listed ? 'Hide from Discover' : 'List on Discover'}
          <span className="menu-item-hint" title={article.listingReason ?? undefined}>
            Now: {status}
            {who && article.listingReason ? ` · ${who}: ${article.listingReason}` : ''}
          </span>
        </span>
      </button>
      <a
        role="menuitem"
        className="menu-item admin-debug-link"
        href={`/api/articles/${article.id}/debug`}
        target="_blank"
        rel="noopener noreferrer"
        onClick={close}
      >
        <Icon name="code" />
        <span className="menu-item-text">Pipeline debug</span>
      </a>
      <Link role="menuitem" className="menu-item workshop-debug-link" to={`/workshop?sourceArticleId=${article.id}`} onClick={close}>
        <Icon name="flask" />
        <span className="menu-item-text">Open in Workshop</span>
      </Link>
      <hr className="menu-divider" />
    </>
  );
}
