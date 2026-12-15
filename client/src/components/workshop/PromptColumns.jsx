/* Two system prompts side by side: the one compared against on the left (read-only), the one being
 * looked at or edited on the right. The two scroll together. While they are identical, the left
 * column is greyed out with a hint to edit the right one. */

import { useRef } from 'react';

/** Scrolls `target` to the same relative position as `source`. */
function syncScroll(source, target) {
  if (!source || !target) return;
  const sourceRange = source.scrollHeight - source.clientHeight;
  const targetRange = target.scrollHeight - target.clientHeight;
  const top = sourceRange > 0 ? (source.scrollTop / sourceRange) * targetRange : 0;
  if (Math.abs(target.scrollTop - top) > 1) target.scrollTop = top;
}

/**
 * @param {object} props
 * @param {{ label: React.ReactNode, text: string }} props.left - Read-only
 * @param {{ label: React.ReactNode, text: string, onChange?: (text: string) => void }} props.right - Editable when onChange is given
 * @param {string} props.sameHint - Shown while the two are identical
 * @param {React.ReactNode} [props.footer] - Under the right column (e.g. a reset link)
 */
export function PromptColumns({ left, right, sameHint, footer }) {
  const leftRef = useRef(null);
  const rightRef = useRef(null);
  // The column the user is scrolling leads; the other follows without echoing back.
  const leader = useRef(null);
  const same = left.text.trim() === right.text.trim();

  function onScroll(from) {
    if (leader.current && leader.current !== from) return;
    leader.current = from;
    if (from === 'left') syncScroll(leftRef.current, rightRef.current);
    else syncScroll(rightRef.current, leftRef.current);
    requestAnimationFrame(() => {
      leader.current = null;
    });
  }

  return (
    <div className={`prompt-columns${same ? ' is-same' : ' is-changed'}`} data-testid="prompt-columns">
      <p className="prompt-columns-status">
        {same ? (
          <>
            <span className="prompt-columns-badge">No changes</span>
            <span>{sameHint}</span>
          </>
        ) : (
          <span className="prompt-columns-badge is-changed">Changed</span>
        )}
      </p>
      <div className="prompt-column is-baseline">
        <p className="prompt-column-label">{left.label}</p>
        <textarea
          ref={leftRef}
          className="prompt-column-text"
          value={left.text}
          readOnly
          aria-label="Prompt compared against"
          onScroll={() => onScroll('left')}
        />
      </div>
      <div className="prompt-column">
        <p className="prompt-column-label">{right.label}</p>
        <textarea
          ref={rightRef}
          className="prompt-column-text"
          value={right.text}
          readOnly={!right.onChange}
          onChange={right.onChange ? (e) => right.onChange(e.target.value) : undefined}
          aria-label={right.onChange ? 'System prompt' : 'Prompt used'}
          onScroll={() => onScroll('right')}
        />
        {footer}
      </div>
    </div>
  );
}
