import { useState } from 'react';
import { api } from '../../api/client.js';

const LABEL = { listed: 'On Discover', hidden: 'Hidden from Discover', pending: 'Discover: not judged yet' };

/** Admin: whether the site lists this article on its public feeds (server/data/listing.js), why,
 * and a switch. The owner's public/private choice still applies on top. */
export function ListingToggle({ article, onChange }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const listed = article.listingStatus === 'listed';

  async function toggle() {
    setBusy(true);
    setError(null);
    try {
      const { listing } = await api.patch(`/api/articles/${article.id}/listing`, { listed: !listed });
      onChange(listing);
    } catch (err) {
      setError(err.code ?? 'Could not change it');
    } finally {
      setBusy(false);
    }
  }

  const who = article.listingDecidedBy === 'admin' ? 'Admin' : article.listingDecidedBy === 'editor' ? 'Editor' : null;
  return (
    <button
      type="button"
      className={`listing-toggle is-${article.listingStatus ?? 'pending'}`}
      onClick={toggle}
      disabled={busy}
      title={[who && article.listingReason ? `${who}: ${article.listingReason}` : null, listed ? 'Click to hide it.' : 'Click to list it.']
        .filter(Boolean)
        .join(' ')}
    >
      {error ?? LABEL[article.listingStatus] ?? LABEL.pending}
    </button>
  );
}
