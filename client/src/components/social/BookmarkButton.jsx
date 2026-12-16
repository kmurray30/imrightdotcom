import { useState } from 'react';
import { api } from '../../api/client.js';
import { useApi } from '../../hooks/useApi.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { useGuestGate } from '../../context/GuestGateContext.jsx';
import { BookmarkFolderModal } from './BookmarkFolderModal.jsx';
import { Icon } from '../ui/Icon.jsx';

/** First click on an un-bookmarked article: quick-add to the default
 * "Unsorted" folder, icon fills. Second click on the filled icon: open the
 * folder-management widget instead of unbookmarking outright — exactly the
 * interaction the user asked for. Bookmarking your own article is allowed
 * (unlike liking it). */
export function BookmarkButton({ articleId }) {
  const { isGuest } = useAuth();
  const { promptSignup } = useGuestGate();
  const { data, setData } = useApi(isGuest ? null : `/api/articles/${articleId}/bookmark-folders`);
  const folders = data?.folders ?? null; // null = not loaded yet
  const setFolders = (next) => setData({ folders: next });
  const [showModal, setShowModal] = useState(false);
  const [busy, setBusy] = useState(false);

  const isBookmarked = folders?.some((f) => f.checked) ?? false;

  async function handleClick() {
    if (isGuest) {
      promptSignup('bookmark this');
      return;
    }
    if (busy) return;
    if (folders && isBookmarked) {
      setShowModal(true);
      return;
    }
    setBusy(true);
    try {
      const data = await api.post(`/api/articles/${articleId}/bookmark`);
      setFolders(data.folders);
    } catch {
      // Leave state as-is; the button just stays unfilled.
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button
        type="button"
        className={`engage-btn engage-icon-only bookmark-button${isBookmarked ? ' is-bookmarked' : ''}`}
        onClick={handleClick}
        disabled={busy}
        aria-pressed={isBookmarked}
        aria-label={isBookmarked ? 'Saved: choose folders' : 'Save'}
        title={isBookmarked ? 'Saved: choose folders' : 'Save'}
      >
        <span className="engage-icon">
          <Icon name="bookmark" filled={isBookmarked} />
        </span>
      </button>
      {showModal && folders && (
        <BookmarkFolderModal
          articleId={articleId}
          folders={folders}
          onChange={setFolders}
          onClose={() => setShowModal(false)}
        />
      )}
    </>
  );
}
