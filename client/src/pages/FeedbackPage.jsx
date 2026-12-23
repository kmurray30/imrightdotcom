import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api/client.js';
import { showToast } from '../components/ui/Toast.jsx';
import { useApi } from '../hooks/useApi.js';
import { REPORT_REASONS } from '../components/article/ReportArticleModal.jsx';

/** Admin-only (see AdminRoute in App.jsx). */
export function FeedbackPage() {
  const { data, error } = useApi('/api/feedback');

  if (!data && !error) return <p className="empty-state">Loading…</p>;
  const feedback = data?.feedback ?? [];

  return (
    <div className="feedback-page">
      <Reports />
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

/** Reported articles waiting for a decision. Either answer is final: later reports don't hide it. */
function Reports() {
  const { data } = useApi('/api/reports');
  const [decided, setDecided] = useState([]);
  const open = (data?.reports ?? []).filter((report) => !decided.includes(report.articleId));
  if (open.length === 0) return null;

  async function decide(articleId, listed) {
    try {
      await api.patch(`/api/articles/${articleId}/listing`, { listed });
      setDecided((ids) => [...ids, articleId]);
    } catch (err) {
      showToast(`Could not change it: ${err.code ?? err.message}`);
    }
  }

  return (
    <section className="reports">
      <h1>Reported articles</h1>
      <ul className="feedback-list">
        {open.map((report) => (
          <li key={report.articleId}>
            <p className="feedback-message">
              <Link to={`/a/${report.articleId}`}>{report.headline ?? report.claimText}</Link>
            </p>
            <p className="feedback-meta">
              {report.count} {report.count === 1 ? 'report' : 'reports'}:{' '}
              {report.reasons.map((reason) => REPORT_REASONS[reason] ?? reason).join(', ')} ·{' '}
              {report.onFeed ? 'on Discover' : 'not on Discover'}
            </p>
            <div className="report-actions">
              <button type="button" onClick={() => decide(report.articleId, true)}>
                List it
              </button>
              <button type="button" onClick={() => decide(report.articleId, false)}>
                Keep it off
              </button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
