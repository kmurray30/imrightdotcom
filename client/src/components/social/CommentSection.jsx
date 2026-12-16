import { useMemo, useState } from 'react';
import { api } from '../../api/client.js';
import { useApi } from '../../hooks/useApi.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { useGuestGate } from '../../context/GuestGateContext.jsx';

function CommentItem({ comment }) {
  // Liking a comment is guest-ok, same reasoning as LikeButton — posting a
  // comment (below, in CommentSection) is still account-gated.
  const [liked, setLiked] = useState(comment.likedByViewer ?? false);
  const [count, setCount] = useState(comment.likeCount);
  const [busy, setBusy] = useState(false);

  async function toggleLike() {
    if (busy) return;
    setBusy(true);
    const next = !liked;
    setLiked(next);
    setCount((c) => c + (next ? 1 : -1));
    try {
      if (next) {
        await api.post(`/api/comments/${comment.id}/like`);
      } else {
        await api.delete(`/api/comments/${comment.id}/like`);
      }
    } catch {
      setLiked(!next);
      setCount((c) => c + (next ? -1 : 1));
    } finally {
      setBusy(false);
    }
  }

  const name = comment.displayName || comment.username || 'Anonymous';
  return (
    <li className="comment-item">
      <span className="comment-avatar" aria-hidden="true">
        {name.trim().charAt(0).toUpperCase() || '?'}
      </span>
      <div className="comment-main">
        <p className="comment-author">
          {name}
          <TimeAgo date={comment.createdAt} />
        </p>
        <p className="comment-body">{comment.body}</p>
        <button
          type="button"
          className={`comment-like ${liked ? 'is-liked' : ''}`}
          onClick={toggleLike}
          disabled={busy}
          aria-pressed={liked}
          aria-label={liked ? 'Unlike comment' : 'Like comment'}
        >
          {liked ? '♥' : '♡'} {count}
        </button>
      </div>
    </li>
  );
}

/** "3h ago" next to a comment's author; the exact time on hover. */
function TimeAgo({ date }) {
  const time = new Date(date);
  if (!date || Number.isNaN(time.getTime())) return null;
  const minutes = Math.max(0, Math.round((Date.now() - time.getTime()) / 60000));
  const label =
    minutes < 1
      ? 'just now'
      : minutes < 60
        ? `${minutes}m ago`
        : minutes < 60 * 24
          ? `${Math.round(minutes / 60)}h ago`
          : minutes < 60 * 24 * 30
            ? `${Math.round(minutes / 60 / 24)}d ago`
            : time.toLocaleDateString(undefined, { dateStyle: 'medium' });
  return (
    <time className="comment-time" dateTime={time.toISOString()} title={time.toLocaleString()}>
      {label}
    </time>
  );
}

export function CommentSection({ articleId }) {
  const { isGuest, user } = useAuth();
  const { promptSignup } = useGuestGate();
  // One seed per time this section mounts (article page load) — see the
  // plan's Comment Ranking section: reused across pagination of this view,
  // regenerated on a fresh page load, so ordering is stable while reading.
  const seed = useMemo(() => crypto.randomUUID(), [articleId]);
  const { data, setData } = useApi(`/api/articles/${articleId}/comments?seed=${seed}`);
  const comments = data?.comments ?? [];
  const [body, setBody] = useState('');
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(event) {
    event.preventDefault();
    if (isGuest) {
      promptSignup('comment');
      return;
    }
    const trimmed = body.trim();
    if (!trimmed) return;
    setSubmitting(true);
    try {
      const { comment } = await api.post(`/api/articles/${articleId}/comments`, { body: trimmed });
      setData((prev) => ({ ...prev, comments: [{ displayName: user?.displayName, username: user?.username, ...comment, likeCount: 0 }, ...(prev?.comments ?? [])] }));
      setBody('');
    } catch {
      // Leave the draft in the box so the user can retry.
    } finally {
      setSubmitting(false);
    }
  }

  // On a phone, the on-screen keyboard commonly covers the Post button
  // below the textarea (a real report: "still no way to submit comments on
  // mobile") — Enter-to-submit means the keyboard's own return/send key
  // works without the button ever needing to be visible. Shift+Enter still
  // inserts a newline, the standard chat-input convention.
  function handleKeyDown(event) {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      handleSubmit(event);
    }
  }

  const canPost = isGuest || body.trim();
  return (
    <section className="comment-section" id="comments">
      <h2>
        Comments{comments.length > 0 && <span className="comment-count">{comments.length}</span>}
      </h2>
      <form onSubmit={handleSubmit} className={`comment-composer ${body ? 'has-text' : ''}`}>
        <textarea
          value={body}
          onChange={(e) => setBody(e.target.value)}
          onKeyDown={handleKeyDown}
          maxLength={2000}
          rows={1}
          placeholder="Add a comment..."
          enterKeyHint="send"
          aria-label="Add a comment"
        />
        <button type="submit" className="button-primary" disabled={submitting || !canPost}>
          Post
        </button>
      </form>
      {comments.length > 0 ? (
        <ul className="comment-list">
          {comments.map((comment) => (
            <CommentItem key={comment.id} comment={comment} />
          ))}
        </ul>
      ) : (
        <p className="empty-state comment-empty">No comments yet.</p>
      )}
    </section>
  );
}
