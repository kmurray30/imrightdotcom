import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext.jsx';
import { api } from '../../api/client.js';
import { FeedbackModal } from './FeedbackModal.jsx';
import { SoundMenuItem } from '../../skins/crt/CrtEffects.jsx';
import { AbTestsModal } from '../../ab/AbTestsModal.jsx';

const DATELINE_DATE = new Date().toLocaleDateString('en-US', {
  weekday: 'long',
  month: 'long',
  day: 'numeric',
  year: 'numeric',
});

/** All nav options live behind one dropdown — previously a flat row of
 * links that, with no responsive handling at all, overlapped and ran off
 * the edge of the screen on a phone-width viewport (confirmed via a real
 * mobile screenshot: "Log out" was cut off past the right edge, unreachable). */
export function Header() {
  const { user, isGuest, refresh } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [isOpen, setIsOpen] = useState(false);
  const [showFeedback, setShowFeedback] = useState(false);
  const [showAbTests, setShowAbTests] = useState(false);
  const menuRef = useRef(null);
  const headerRef = useRef(null);
  // The header is fixed (see .site-header in index.css); the page starts
  // below it by its height, kept in --header-h.
  useLayoutEffect(() => {
    const header = headerRef.current;
    if (!header) return undefined;
    const update = () => document.documentElement.style.setProperty('--header-h', `${header.offsetHeight}px`);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(header);
    return () => observer.disconnect();
  }, []);
  // Carried to LoginPage/SignupPage so a successful auth returns here
  // instead of always bouncing to home — e.g. logging in from an article
  // page should land back on that article.
  const returnTo = { from: `${location.pathname}${location.search}` };

  useEffect(() => {
    if (!isOpen) return undefined;
    function handleClickOutside(event) {
      if (menuRef.current && !menuRef.current.contains(event.target)) setIsOpen(false);
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [isOpen]);

  async function handleLogout() {
    setIsOpen(false);
    await api.post('/api/account/logout');
    await refresh();
    navigate('/');
  }

  return (
    <header className="site-header" ref={headerRef}>
      <Link to="/" className="site-logo">
        imright.com
      </Link>
      {/* Hidden in the Classic look; skins that want a newspaper-style
       * dateline under the logo show it (see src/skins/). */}
      <div className="site-dateline" aria-hidden="true">
        <span>Est. 2025</span>
        <span>{DATELINE_DATE}</span>
        <span>Every belief, independently confirmed</span>
      </div>
      <div className="site-nav-menu" ref={menuRef}>
        <button
          type="button"
          className={`site-nav-toggle${isGuest ? ' is-icon' : ''}${isOpen ? ' is-open' : ''}`}
          onClick={() => setIsOpen((open) => !open)}
          aria-haspopup="true"
          aria-expanded={isOpen}
          aria-label="Menu"
        >
          {isGuest ? (
            <svg className="nav-toggle-icon" viewBox="0 0 24 24" width="24" height="24" aria-hidden="true">
              <line className="nav-bar nav-bar-1" x1="4" y1="7" x2="20" y2="7" />
              <line className="nav-bar nav-bar-2" x1="4" y1="12" x2="20" y2="12" />
              <line className="nav-bar nav-bar-3" x1="4" y1="17" x2="20" y2="17" />
            </svg>
          ) : (
            <span className="nav-toggle-avatar" aria-hidden="true">
              {(user?.displayName || 'A').trim().charAt(0).toUpperCase()}
            </span>
          )}
        </button>
        {isOpen && (
          <nav className="site-nav-dropdown">
            <Link to="/history" onClick={() => setIsOpen(false)}>
              History
            </Link>
            {!isGuest && (
              <Link to="/bookmarks" onClick={() => setIsOpen(false)}>
                Bookmarks
              </Link>
            )}
            {!isGuest && user?.username && (
              <Link to={`/u/${user.username}`} onClick={() => setIsOpen(false)}>
                {user.displayName}
              </Link>
            )}
            {user?.isAdmin && (
              <Link to="/workshop" onClick={() => setIsOpen(false)}>
                Workshop
              </Link>
            )}
            {user?.isAdmin && (
              <Link to="/feedback" onClick={() => setIsOpen(false)}>
                Feedback
              </Link>
            )}
            {/* The reskin gallery: admins only (see src/skins/skinState.js). */}
            {user?.isAdmin && (
              <Link to="/skins" onClick={() => setIsOpen(false)}>
                Skins
              </Link>
            )}
            {user?.isAdmin && (
              <button
                type="button"
                className="link-button"
                onClick={() => {
                  setIsOpen(false);
                  setShowAbTests(true);
                }}
              >
                A/B tests
              </button>
            )}
            {/* Where versions of the article writing get rated (tools/writing-lab/grok/page.html).
             * A private Claude page: it opens for its owner only. */}
            {user?.isAdmin && (
              <a
                href="https://claude.ai/artifact/5gcKuBEteudAi5PH2HwZ15"
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => setIsOpen(false)}
              >
                Writing comparison
              </a>
            )}
            <button
              type="button"
              className="link-button"
              onClick={() => {
                setIsOpen(false);
                setShowFeedback(true);
              }}
            >
              Give feedback
            </button>
            <SoundMenuItem />
            {isGuest ? (
              <>
                <Link to="/login" state={returnTo} onClick={() => setIsOpen(false)}>
                  Log in
                </Link>
                <Link to="/signup" state={returnTo} onClick={() => setIsOpen(false)}>
                  Sign up
                </Link>
              </>
            ) : (
              <button type="button" onClick={handleLogout} className="link-button">
                Log out
              </button>
            )}
          </nav>
        )}
      </div>
      {showFeedback && <FeedbackModal onClose={() => setShowFeedback(false)} />}
      {showAbTests && <AbTestsModal onClose={() => setShowAbTests(false)} />}
    </header>
  );
}
