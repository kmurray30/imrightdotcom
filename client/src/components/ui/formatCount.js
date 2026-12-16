const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });

/** 950 → "950", 1234 → "1.2K", the way social apps show counts. */
export function formatCount(value) {
  const number = Number(value) || 0;
  return number < 1000 ? String(number) : compact.format(number);
}
