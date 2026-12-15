import { useApi } from '../hooks/useApi.js';

/** Admin-only (see AdminRoute in App.jsx). */
export function FeedbackPage() {
  const { data, error } = useApi('/api/feedback');

  if (!data && !error) return <p className="empty-state">Loading…</p>;
  const feedback = data?.feedback ?? [];

  return (
    <div className="feedback-page">
      <h1>Feedback</h1>
      {feedback.length === 0 ? (
        <p className="empty-state">No feedback yet.</p>
      ) : (
        <ul className="feedback-list">
          {feedback.map((item) => (
            <li key={item.id}>
              <p className="feedback-message">{item.message}</p>
              <p className="feedback-meta">
                {item.username ? `@${item.username}` : item.email} · {new Date(item.createdAt).toLocaleString()}
              </p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
