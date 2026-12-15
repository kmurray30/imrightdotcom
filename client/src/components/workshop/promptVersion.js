/** "v3 · Dec 2, 2026" for a prompt version from the Workshop API, or null. */
export function versionLabel(info) {
  if (!info) return null;
  const date = new Date(info.firstSeenAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  return `v${info.version} · ${date}`;
}
