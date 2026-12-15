/**
 * Any value a model put where text belongs, as text: models don't always follow the asked-for
 * shape (an "analysis" can come back as a list of paragraphs, or { P1, P2 }), and the page renders
 * only strings.
 */
export function asText(value) {
  if (value == null) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) return value.map(asText).filter(Boolean).join('\n\n');
  if (typeof value === 'object') return typeof value.text === 'string' ? value.text : Object.values(value).map(asText).filter(Boolean).join('\n\n');
  return '';
}
