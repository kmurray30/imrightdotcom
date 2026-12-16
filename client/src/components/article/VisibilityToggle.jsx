import { useState } from 'react';
import { api } from '../../api/client.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { useGuestGate } from '../../context/GuestGateContext.jsx';
import { Icon } from '../ui/Icon.jsx';
import { showToast } from '../ui/Toast.jsx';

/** Only rendered for the article's own owner (see ArticlePage): a small chip by their name saying
 * who can find it, which switches it on click. Guests can't actually publish: a guest owner sees
 * the same chip, and clicking it prompts signup instead of calling the API. */
export function VisibilityToggle({ articleId, initialIsPublic, onChange }) {
  const { isGuest } = useAuth();
  const { promptSignup } = useGuestGate();
  const [isPublic, setIsPublic] = useState(initialIsPublic);
  const [busy, setBusy] = useState(false);

  async function toggle() {
    if (isGuest) {
      promptSignup('make this article public');
      return;
    }
    if (busy) return;
    const next = !isPublic;
    // Optimistic, so the chip doesn't sit on the old state for the whole round trip.
    setIsPublic(next);
    setBusy(true);
    try {
      const { article } = await api.patch(`/api/articles/${articleId}/visibility`, { isPublic: next });
      setIsPublic(article.isPublic);
      onChange?.(article.isPublic);
      showToast(article.isPublic ? 'Public: anyone can find it' : 'Private: only people with the link');
    } catch {
      setIsPublic(!next); // roll back to the pre-click state
      showToast('Could not change who can see it');
    } finally {
      setBusy(false);
    }
  }

  return (
    <button
      type="button"
      role="switch"
      aria-checked={isPublic}
      className={`visibility-toggle ${isPublic ? 'is-public' : 'is-private'}`}
      onClick={toggle}
      title={isPublic ? 'Anyone can find it. Click to make it private.' : 'Only people with the link. Click to make it public.'}
    >
      <Icon name={isPublic ? 'globe' : 'lock'} />
      {isPublic ? 'Public' : 'Private'}
    </button>
  );
}
