/* A system prompt compared with the one it is measured against (the prompt an article was made
 * with, or the latest prompt): changed words highlighted, unchanged stretches folded away. When
 * the two are the same, a greyed-out panel says so and suggests editing to see differences. */

import { useMemo } from 'react';
import { countChangedWords, diffPrompts } from './promptDiff.js';

// Unchanged stretches longer than this many non-blank lines fold into a "N unchanged lines" toggle.
const MAX_VISIBLE_UNCHANGED = 2;

function SameBlock({ lines }) {
  const nonBlank = lines.filter((line) => line.trim());
  if (nonBlank.length === 0) return null;
  const text = lines.join('\n').replace(/^\n+|\n+$/g, '');
  if (nonBlank.length <= MAX_VISIBLE_UNCHANGED) return <div className="prompt-diff-same">{text}</div>;
  return (
    <details className="prompt-diff-fold">
      <summary>
        {nonBlank.length} unchanged line{nonBlank.length === 1 ? '' : 's'}
      </summary>
      <div className="prompt-diff-same">{text}</div>
    </details>
  );
}

function ChangeBlock({ block }) {
  if (block.words) {
    return (
      <div className="prompt-diff-change">
        {block.words.map((run, i) =>
          run.type === 'add' ? (
            <ins key={i}>{run.text}</ins>
          ) : run.type === 'del' ? (
            <del key={i}>{run.text}</del>
          ) : (
            <span key={i}>{run.text}</span>
          )
        )}
      </div>
    );
  }
  return (
    <div className="prompt-diff-change">
      {block.removed.length > 0 && <del className="prompt-diff-lines">{block.removed.join('\n')}</del>}
      {block.added.length > 0 && <ins className="prompt-diff-lines">{block.added.join('\n')}</ins>}
    </div>
  );
}

/**
 * @param {object} props
 * @param {string} props.before - The prompt compared against
 * @param {string} props.after - The prompt being looked at
 * @param {React.ReactNode} props.beforeLabel
 * @param {React.ReactNode} props.afterLabel
 * @param {string} props.sameHint - Shown when the two are identical
 */
export function PromptDiff({ before, after, beforeLabel, afterLabel, sameHint }) {
  const same = before.trim() === after.trim();
  const blocks = useMemo(() => (same ? [] : diffPrompts(before.trim(), after.trim())), [same, before, after]);
  const counts = useMemo(() => countChangedWords(blocks), [blocks]);

  if (same) {
    return (
      <div className="prompt-diff is-same" data-testid="prompt-diff">
        <p className="prompt-diff-header">
          <span className="prompt-diff-badge">No changes</span>
          <span>{beforeLabel}</span>
        </p>
        <p className="prompt-diff-hint">{sameHint}</p>
      </div>
    );
  }

  return (
    <div className="prompt-diff" data-testid="prompt-diff">
      <p className="prompt-diff-header">
        <span className="prompt-diff-badge is-changed">Changed</span>
        <span>
          {beforeLabel} → {afterLabel}
        </span>
        <span className="prompt-diff-counts">
          <ins>+{counts.added}</ins> <del>−{counts.removed}</del> words
        </span>
      </p>
      <div className="prompt-diff-body">
        {blocks.map((block, i) =>
          block.type === 'same' ? <SameBlock key={i} lines={block.lines} /> : <ChangeBlock key={i} block={block} />
        )}
      </div>
    </div>
  );
}
