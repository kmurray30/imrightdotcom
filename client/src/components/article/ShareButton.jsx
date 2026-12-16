import { Icon } from '../ui/Icon.jsx';
import { showToast } from '../ui/Toast.jsx';

/** Any article is shareable via its direct link regardless of visibility
 * (requirement 4) — this never checks isPublic. On a phone it opens the system share sheet;
 * elsewhere it copies the link. */
export function ShareButton({ title }) {
  async function handleClick() {
    const url = window.location.href;
    const isPhone = window.matchMedia?.('(pointer: coarse)').matches;
    if (isPhone && navigator.share) {
      try {
        await navigator.share({ title, url });
        return;
      } catch (error) {
        if (error?.name === 'AbortError') return;
      }
    }
    try {
      await navigator.clipboard.writeText(url);
      showToast('Link copied');
    } catch {
      showToast('Copy the link from the address bar');
    }
  }

  return (
    <button type="button" className="engage-btn engage-icon-only share-button" onClick={handleClick} aria-label="Share" title="Share">
      <span className="engage-icon">
        <Icon name="share" />
      </span>
    </button>
  );
}
