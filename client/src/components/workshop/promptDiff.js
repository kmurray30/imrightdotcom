/* Diff of two system prompts for the Workshop: by line first, then by word inside each changed
 * stretch, so an edited sentence shows just the words that changed. */

// Above this many cells (tokens before × tokens after), a changed stretch is shown as whole
// removed and added lines instead of word by word, to keep the page responsive.
const MAX_WORD_DIFF_CELLS = 4_000_000;

/** Longest-common-subsequence diff: [{ type: 'same' | 'del' | 'add', value }]. */
function diffSequences(a, b) {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }

  const midA = a.slice(start, endA);
  const midB = b.slice(start, endB);
  const rows = midA.length + 1;
  const cols = midB.length + 1;
  // lengths[i][j] = LCS length of midA[i:] and midB[j:]
  const lengths = new Uint32Array(rows * cols);
  for (let i = midA.length - 1; i >= 0; i--) {
    for (let j = midB.length - 1; j >= 0; j--) {
      lengths[i * cols + j] =
        midA[i] === midB[j]
          ? lengths[(i + 1) * cols + j + 1] + 1
          : Math.max(lengths[(i + 1) * cols + j], lengths[i * cols + j + 1]);
    }
  }

  const ops = a.slice(0, start).map((value) => ({ type: 'same', value }));
  let i = 0;
  let j = 0;
  while (i < midA.length && j < midB.length) {
    if (midA[i] === midB[j]) {
      ops.push({ type: 'same', value: midA[i] });
      i++;
      j++;
    } else if (lengths[(i + 1) * cols + j] >= lengths[i * cols + j + 1]) {
      ops.push({ type: 'del', value: midA[i++] });
    } else {
      ops.push({ type: 'add', value: midB[j++] });
    }
  }
  while (i < midA.length) ops.push({ type: 'del', value: midA[i++] });
  while (j < midB.length) ops.push({ type: 'add', value: midB[j++] });
  for (const value of a.slice(endA)) ops.push({ type: 'same', value });
  return ops;
}

function tooBigToDiff(a, b) {
  return a.length * b.length > MAX_WORD_DIFF_CELLS;
}

/** Word-level diff of two texts, as runs of { type, text }; null when too large to compute. */
export function diffWords(before, after) {
  // Each word keeps the whitespace after it, so a lone space never counts as an unchanged stretch.
  const tokens = (text) => text.split(/(?<=\s)(?=\S)/).filter(Boolean);
  const a = tokens(before);
  const b = tokens(after);
  if (tooBigToDiff(a, b)) return null;
  const runs = [];
  for (const op of diffSequences(a, b)) {
    const last = runs[runs.length - 1];
    if (last?.type === op.type) last.text += op.value;
    else runs.push({ type: op.type, text: op.value });
  }
  return runs;
}

// A changed stretch that keeps less than this share of its shorter side is shown as the old lines,
// then the new ones: word by word, a rewrite is a confetti of tiny matches. (Against the shorter
// side, so a sentence added to a kept line still shows inline.)
const MIN_KEPT_SHARE_FOR_WORD_DIFF = 0.6;

function wordsIfMostlyEdited(removed, added) {
  if (!removed || !added) return null;
  const runs = diffWords(removed, added);
  if (!runs) return null;
  const kept = runs.filter((run) => run.type === 'same').reduce((sum, run) => sum + run.text.length, 0);
  return kept / Math.min(removed.length, added.length) >= MIN_KEPT_SHARE_FOR_WORD_DIFF ? runs : null;
}

/**
 * @returns {Array<{ type: 'same', lines: string[] } | { type: 'change', removed: string[], added: string[], words: Array<{type, text}> | null }>}
 */
export function diffPrompts(before, after) {
  const a = before.split('\n');
  const b = after.split('\n');
  const ops = tooBigToDiff(a, b)
    ? [...a.map((value) => ({ type: 'del', value })), ...b.map((value) => ({ type: 'add', value }))]
    : diffSequences(a, b);

  const blocks = [];
  for (const op of ops) {
    const last = blocks[blocks.length - 1];
    if (op.type === 'same') {
      if (last?.type === 'same') last.lines.push(op.value);
      else blocks.push({ type: 'same', lines: [op.value] });
    } else {
      const block = last?.type === 'change' ? last : { type: 'change', removed: [], added: [] };
      if (block !== last) blocks.push(block);
      (op.type === 'del' ? block.removed : block.added).push(op.value);
    }
  }
  for (const block of blocks) {
    if (block.type === 'change') block.words = wordsIfMostlyEdited(block.removed.join('\n'), block.added.join('\n'));
  }
  return blocks;
}

/** Words added and removed, for a one-line summary. */
export function countChangedWords(blocks) {
  const words = (text) => text.split(/\s+/).filter(Boolean).length;
  let added = 0;
  let removed = 0;
  for (const block of blocks) {
    if (block.type !== 'change') continue;
    if (block.words) {
      for (const run of block.words) {
        if (run.type === 'add') added += words(run.text);
        if (run.type === 'del') removed += words(run.text);
      }
    } else {
      added += words(block.added.join(' '));
      removed += words(block.removed.join(' '));
    }
  }
  return { added, removed };
}

/** "v3 · Dec 2" for a prompt version from the API, or null. */
export function versionLabel(info) {
  if (!info) return null;
  const date = new Date(info.firstSeenAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  return `v${info.version} · ${date}`;
}
