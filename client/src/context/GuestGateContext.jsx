import { createContext, useContext, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Modal } from '../components/ui/Modal.jsx';

const GuestGateContext = createContext(null);

/**
 * Real action buttons (Like, Save, Follow, Post a comment, the visibility
 * toggle) are always visible and clickable now, even for guests — a real
 * report called having "Sign up to ___" repeated three separate times
 * across one article page "crazy". Pressing one as a guest calls
 * promptSignup() instead of performing the action, which pops this one
 * shared modal rather than hiding the control behind inline prompt text.
 */
/* What each gated action says: a heading that names what they were after,
 * and why an account gets it. Anything else gets the generic pair. */
const PITCHES = {
  'bookmark this': {
    title: 'Save it for later',
    body: 'Make a free account to bookmark articles and sort them into folders.',
  },
  comment: {
    title: 'Join the conversation',
    body: 'Make a free account to comment on articles.',
  },
  'follow people': {
    title: 'Follow fellow researchers',
    body: 'Make a free account to follow people and see what they uncover.',
  },
  'make this article public': {
    title: 'Go public',
    body: 'Make a free account to put your article on the public feed.',
  },
};

export function GuestGateProvider({ children }) {
  const [pitch, setPitch] = useState(null);
  const location = useLocation();

  function promptSignup(actionText) {
    setPitch(
      PITCHES[actionText] ?? {
        title: 'Create a free account',
        body: actionText ? `Sign up to ${actionText}.` : 'Sign up to do that.',
      }
    );
  }

  function close() {
    setPitch(null);
  }

  // Signing up or logging in comes straight back here.
  const back = { from: `${location.pathname}${location.search}` };

  return (
    <GuestGateContext.Provider value={{ promptSignup }}>
      {children}
      {pitch && (
        <Modal onClose={close} className="guest-gate" labelledBy="guest-gate-title">
          <button type="button" className="guest-gate-close" aria-label="Close" onClick={close}>
            ×
          </button>
          <h3 id="guest-gate-title">{pitch.title}</h3>
          <p className="guest-gate-body">{pitch.body}</p>
          <div className="guest-gate-actions">
            <Link to="/signup" state={back} className="guest-gate-btn button-primary" onClick={close}>
              Sign up free
            </Link>
            <Link to="/login" state={back} className="guest-gate-btn guest-gate-login" onClick={close}>
              Log in
            </Link>
          </div>
          <button type="button" className="guest-gate-dismiss" onClick={close}>
            Not now
          </button>
        </Modal>
      )}
    </GuestGateContext.Provider>
  );
}

export function useGuestGate() {
  const ctx = useContext(GuestGateContext);
  if (!ctx) throw new Error('useGuestGate must be used within GuestGateProvider');
  return ctx;
}
