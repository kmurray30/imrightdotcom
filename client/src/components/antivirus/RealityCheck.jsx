import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { alertChime } from '../../skins/crt/crtAudio.js';
import './realityCheck.css';

/* RealityCheck: the counterarguments, shown as alerts from a fake antivirus
 * that lives outside the site. It deliberately looks like a different
 * program (light system-window chrome, its own fonts, above the CRT effects
 * so it never fades or glitches) because it is the reader's safety net, not
 * part of the "research".
 *
 * How it behaves:
 *   - Nothing for FIRST_DELAY_MS after the article is ready and the
 *     counterarguments have arrived.
 *   - A section counts as read once its top passes READ_LINE of the way down
 *     the screen and stays past it for DWELL_MS (sections the reader has
 *     already scrolled past count too). Then its threat is "detected".
 *   - Detected threats pop up one at a time as a small toast in the corner,
 *     for SHOW_MS (shorter when more are waiting), GAP_MS apart. Hovering a
 *     toast holds it. Clicking it opens the full threat report.
 *   - Once a toast goes, a shield stays in the corner with the number of
 *     threats found; clicking it opens the report on the latest one.
 */

export const PRODUCT_NAME = 'RealityCheck';

const FIRST_DELAY_MS = 4000;
const DWELL_MS = 2500;
const READ_LINE = 0.55;
const SHOW_MS = 10000;
const SHOW_MS_BUSY = 6000;
const GAP_MS = 1500;
const TICK_MS = 300;
const LEAVE_MS = 220;

const SEVERITIES = ['low', 'medium', 'high', 'critical'];
const FALLBACK_THREAT = 'Suspicious claim';

function severityOf(item) {
  const value = String(item?.severity ?? '').toLowerCase().trim();
  return SEVERITIES.includes(value) ? value : 'high';
}

function threatOf(item) {
  const value = String(item?.threat ?? '').trim();
  return value || FALLBACK_THREAT;
}

function ShieldIcon({ size = 16 }) {
  return (
    <svg className="rc-shield" viewBox="0 0 24 24" width={size} height={size} aria-hidden="true">
      <path d="M12 2 4 5v6c0 5 3.4 9.4 8 11 4.6-1.6 8-6 8-11V5l-8-3z" fill="currentColor" />
      <path d="m8.5 12 2.4 2.4 4.6-4.8" fill="none" stroke="#fff" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function WarningIcon({ size = 34 }) {
  return (
    <svg className="rc-warning" viewBox="0 0 48 48" width={size} height={size} aria-hidden="true">
      <path d="M24 4 2 43h44L24 4z" fill="#ffcc00" stroke="#8a6d00" strokeWidth="2" strokeLinejoin="round" />
      <rect x="21.6" y="16" width="4.8" height="15" rx="2" fill="#1a1a1a" />
      <circle cx="24" cy="36.5" r="2.8" fill="#1a1a1a" />
    </svg>
  );
}

function SeverityBadge({ severity }) {
  return <span className={`rc-severity rc-severity-${severity}`}>{severity}</span>;
}

function Toast({ item, leaving, onOpen, onDismiss, onHold }) {
  return (
    <div
      className={`rc-window rc-toast${leaving ? ' is-leaving' : ''}`}
      role="status"
      aria-live="polite"
      onMouseEnter={() => onHold(true)}
      onMouseLeave={() => onHold(false)}
      onFocus={() => onHold(true)}
      onBlur={() => onHold(false)}
    >
      <div className="rc-titlebar">
        <ShieldIcon />
        <span className="rc-title">{PRODUCT_NAME} Antivirus</span>
        <button type="button" className="rc-close" aria-label="Dismiss alert" onClick={onDismiss}>
          ×
        </button>
      </div>
      <button type="button" className="rc-toast-body" onClick={onOpen}>
        <WarningIcon size={30} />
        <span className="rc-toast-text">
          <span className="rc-toast-kicker">
            Threat detected: <strong>{threatOf(item)}</strong>
          </span>
          <span className="rc-toast-blurb">{item.blurb}</span>
          <span className="rc-toast-cta">Click for the full report ›</span>
        </span>
      </button>
    </div>
  );
}

function Report({ items, position, setPosition, onClose }) {
  const item = items[position];
  const closeRef = useRef(null);

  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (event) => {
      if (event.key === 'Escape') onClose();
      if (event.key === 'ArrowLeft') setPosition((p) => Math.max(0, p - 1));
      if (event.key === 'ArrowRight') setPosition((p) => Math.min(items.length - 1, p + 1));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [items.length, onClose, setPosition]);

  if (!item) return null;
  const severity = severityOf(item);
  const paragraphs = String(item.analysis ?? '')
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);

  return (
    <div className="rc-backdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div className="rc-window rc-report" role="dialog" aria-modal="true" aria-labelledby="rc-report-blurb">
        <div className="rc-titlebar">
          <ShieldIcon />
          <span className="rc-title">{PRODUCT_NAME} Antivirus: threat report</span>
          <button type="button" className="rc-close" aria-label="Close report" onClick={onClose}>
            ×
          </button>
        </div>
        <div className="rc-report-body">
          <div className="rc-report-head">
            <WarningIcon size={44} />
            <dl className="rc-report-facts">
              <dt>Threat</dt>
              <dd>{threatOf(item)}</dd>
              <dt>Severity</dt>
              <dd>
                <SeverityBadge severity={severity} />
              </dd>
              {item.heading && (
                <>
                  <dt>Found in</dt>
                  <dd className="rc-found-in">“{item.heading}”</dd>
                </>
              )}
            </dl>
          </div>
          <p className="rc-report-blurb" id="rc-report-blurb">
            {item.blurb}
          </p>
          {paragraphs.map((text, index) => (
            <p key={index} className="rc-report-analysis">
              {text}
            </p>
          ))}
        </div>
        <div className="rc-report-footer">
          {items.length > 1 ? (
            <div className="rc-pager">
              <button type="button" className="rc-btn" disabled={position === 0} onClick={() => setPosition(position - 1)}>
                ‹ Prev
              </button>
              <span className="rc-pager-count">
                {position + 1} of {items.length}
              </span>
              <button
                type="button"
                className="rc-btn"
                disabled={position === items.length - 1}
                onClick={() => setPosition(position + 1)}
              >
                Next ›
              </button>
            </div>
          ) : (
            <span />
          )}
          <button type="button" className="rc-btn rc-btn-primary" ref={closeRef} onClick={onClose}>
            OK, fair
          </button>
        </div>
      </div>
    </div>
  );
}

/** The antivirus for one article. `counterarguments[i]` belongs to the i-th
 * `.article-section` inside `articleRef`. `ready` holds everything back
 * until the article has finished building itself on screen. */
export function RealityCheck({ articleRef, counterarguments, headings = [], ready = true }) {
  // One render per change to this state; the timing lives in refs.
  const [detected, setDetected] = useState([]); // section indexes, in the order found
  const [toast, setToast] = useState(null); // { index, leaving }
  const [reportAt, setReportAt] = useState(null); // position in `detected`, or null
  const hold = useRef(false);
  const dismissRef = useRef(() => {}); // ends the current toast early (set by the effect below)
  const reportOpen = useRef(false);
  useEffect(() => {
    reportOpen.current = reportAt !== null;
  }, [reportAt]);

  // In the /skins gallery the site runs inside small iframes: no popups there.
  const embedded = typeof window !== 'undefined' && window.self !== window.top;
  const hasThreats = Array.isArray(counterarguments) && counterarguments.some((c) => c?.blurb);
  const active = ready && hasThreats && !embedded;

  useEffect(() => {
    if (!active) return undefined;
    const startedAt = Date.now();
    const reachedAt = new Map();
    const found = new Set();
    const queue = [];
    let current = null; // { index, until }
    let nextAllowed = 0;
    let leaveTimer = 0;

    const tick = () => {
      const now = Date.now();
      if (now - startedAt < FIRST_DELAY_MS || document.hidden) return;

      // Which sections has the reader reached, and for how long?
      const sections = articleRef.current?.querySelectorAll('.article-section') ?? [];
      const line = window.innerHeight * READ_LINE;
      sections.forEach((section, index) => {
        if (found.has(index) || !counterarguments[index]?.blurb) return;
        if (section.getBoundingClientRect().top >= line) {
          reachedAt.delete(index);
          return;
        }
        if (!reachedAt.has(index)) reachedAt.set(index, now);
        if (now - reachedAt.get(index) >= DWELL_MS) {
          found.add(index);
          queue.push(index);
          setDetected((list) => [...list, index]);
        }
      });

      // One toast at a time; none while the report is open.
      if (current) {
        // A toast the reader dismissed (until 0) goes now; otherwise it waits
        // out its time, held while hovered or while the report is open.
        if (current.until === 0 || (now >= current.until && !hold.current && !reportOpen.current)) {
          setToast({ index: current.index, leaving: true });
          current = null;
          nextAllowed = now + GAP_MS;
          leaveTimer = window.setTimeout(() => setToast(null), LEAVE_MS);
        }
      } else if (queue.length && now >= nextAllowed && !reportOpen.current) {
        const index = queue.shift();
        current = { index, until: now + (queue.length ? SHOW_MS_BUSY : SHOW_MS) };
        window.clearTimeout(leaveTimer);
        setToast({ index, leaving: false });
        alertChime();
      }
    };

    const interval = window.setInterval(tick, TICK_MS);
    dismissRef.current = () => {
      if (current) current.until = 0;
    };
    return () => {
      window.clearInterval(interval);
      window.clearTimeout(leaveTimer);
      dismissRef.current = () => {};
    };
  }, [active, articleRef, counterarguments]);

  const dismiss = () => {
    hold.current = false;
    dismissRef.current();
  };

  const closeReport = useCallback(() => setReportAt(null), []);

  if (!active || typeof document === 'undefined') return null;

  const items = detected.map((index) => ({ ...counterarguments[index], heading: headings[index] }));
  const toastItem = toast && counterarguments[toast.index];

  return createPortal(
    <div id="realitycheck" className="rc-root">
      {toastItem && reportAt === null ? (
        <Toast
          item={toastItem}
          leaving={toast.leaving}
          onHold={(on) => {
            hold.current = on;
          }}
          onDismiss={dismiss}
          onOpen={() => {
            setReportAt(Math.max(0, detected.indexOf(toast.index)));
            dismiss();
          }}
        />
      ) : (
        detected.length > 0 &&
        reportAt === null && (
          <button
            type="button"
            className="rc-tray"
            aria-label={`${PRODUCT_NAME}: ${detected.length} ${detected.length === 1 ? 'threat' : 'threats'} found. Open report`}
            title={`${PRODUCT_NAME}: ${detected.length} ${detected.length === 1 ? 'threat' : 'threats'} found`}
            onClick={() => setReportAt(detected.length - 1)}
          >
            <ShieldIcon size={22} />
            <span className="rc-tray-count">{detected.length}</span>
          </button>
        )
      )}
      {reportAt !== null && (
        <Report items={items} position={reportAt} setPosition={setReportAt} onClose={closeReport} />
      )}
    </div>,
    document.body
  );
}
