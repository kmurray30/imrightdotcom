import { useState } from 'react';
import { api } from '../../api/client.js';
import { Modal } from '../ui/Modal.jsx';
import { showToast } from '../ui/Toast.jsx';

// The keys are server/data/reports.js's.
export const REPORT_REASONS = {
  hateful: 'Hateful or harassing',
  private_person: 'About a real private person',
  dangerous: 'Could get someone hurt',
  sexual: 'Sexual content',
  other: 'Something else',
};

/** One tap on a reason sends the report. */
export function ReportArticleModal({ articleId, onClose }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  async function send(reason) {
    setBusy(true);
    setError(null);
    try {
      await api.post(`/api/articles/${articleId}/report`, { reason });
      showToast('Reported. Thanks, a human will look.');
      onClose();
    } catch {
      setError('Could not send the report. Please try again.');
      setBusy(false);
    }
  }

  return (
    <Modal onClose={onClose}>
      <h3>What's wrong with it?</h3>
      <p className="delete-warning">Being ridiculous is the point here. Being harmful isn't.</p>
      <div className="report-reasons">
        {Object.entries(REPORT_REASONS).map(([reason, label]) => (
          <button key={reason} type="button" disabled={busy} onClick={() => send(reason)}>
            {label}
          </button>
        ))}
      </div>
      {error && <p className="form-error">{error}</p>}
    </Modal>
  );
}
