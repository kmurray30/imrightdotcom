/** Who made a Wikimedia Commons photo, and its licence, from Commons' own API. */

import { callExternalApi, HttpStatusError, timeoutSignal } from '../external-api.js';

const plain = (html) =>
  String(html ?? '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;|&#160;/g, ' ')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * @param {string} file - A Commons file name, or the address of its page (.../wiki/File:Name.jpg)
 * @returns {Promise<{ by?: string, license?: string, licenseUrl?: string } | null>}
 */
export async function fetchCommonsCredit(file) {
  let name = file;
  if (/^https?:/.test(file)) {
    const match = /\/wiki\/File:([^?#]+)/.exec(file);
    if (!match) return null;
    name = decodeURIComponent(match[1]);
  }
  const url = new URL('https://commons.wikimedia.org/w/api.php');
  url.search = new URLSearchParams({
    action: 'query',
    format: 'json',
    formatversion: '2',
    titles: `File:${name}`,
    prop: 'imageinfo',
    iiprop: 'extmetadata',
    iiextmetadatafilter: 'Artist|Attribution|LicenseShortName|LicenseUrl',
  });
  const data = await callExternalApi({
    service: 'commons',
    operation: 'credit',
    pipelineStep: 'hero_photo',
    maxRetries: 1,
    fn: async () => {
      const response = await fetch(url, {
        signal: timeoutSignal(3000),
        headers: { 'User-Agent': process.env.WIKIMEDIA_USER_AGENT?.trim() || 'photo-credit/1.0' },
      });
      if (!response.ok) throw new HttpStatusError(response.status, `Commons error ${response.status}`);
      return response.json();
    },
  });
  return creditFrom(data?.query?.pages?.[0]?.imageinfo?.[0]?.extmetadata);
}

/** The credit in Commons' metadata, whose values are bits of HTML. */
export function creditFrom(meta) {
  if (!meta) return null;
  const by = plain(meta.Attribution?.value || meta.Artist?.value).slice(0, 120);
  const license = plain(meta.LicenseShortName?.value).slice(0, 60);
  const licenseUrl = plain(meta.LicenseUrl?.value).replace(/^\/\//, 'https://');
  if (!by && !license) return null;
  return { ...(by && { by }), ...(license && { license }), ...(/^https?:\/\//.test(licenseUrl) && { licenseUrl }) };
}
