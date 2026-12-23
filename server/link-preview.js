/**
 * What a link to the site shows where it's pasted (chats, social sites), and its browser tab: the
 * app's index.html with the page's own title, description and image in its <head>. Those readers
 * don't run the app, so the server has to write them.
 */

import fs from 'fs';
import path from 'path';
import sharp from 'sharp';
import { sql } from 'drizzle-orm';
import { getDb } from './db/index.js';
import { getArticleImagesRoot } from '../lib/image-cache.js';

const SITE = 'imright.com';
const TAGLINE = "State any belief. We'll prove you right.";
const DESCRIPTION_LENGTH = 200;
const CARD = { width: 1200, height: 630 };
const ARTICLE_PATH = /^\/a\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\/?$/i;

const escapeHtml = (text) =>
  String(text).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

/** The article's opening without its citation links, cut at a word. */
function describe(intro) {
  const text = String(intro ?? '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/\s+/g, ' ').trim();
  if (text.length <= DESCRIPTION_LENGTH) return text;
  return `${text.slice(0, DESCRIPTION_LENGTH).replace(/\s+\S*$/, '')}…`;
}

async function findArticle(id) {
  const { rows } = await getDb().execute(sql`
    SELECT id, claim_text AS claim, article_data->>'headline' AS headline, article_data->>'intro' AS intro,
           article_data->>'slug' AS slug, article_data->'images'->>'hero' AS hero,
           (is_public AND listing_status = 'listed') AS listed
    FROM articles WHERE id = ${id}
  `);
  return rows[0] ?? null;
}

/** The <head> tags for a page. An article that isn't on the public feeds stays out of search engines. */
export function previewTags({ origin, pathname, article }) {
  const title = article ? article.headline || article.claim : SITE;
  const description = (article && describe(article.intro)) || TAGLINE;
  const image = article?.hero ? `${origin}/a/${article.id}/card.jpg?v=${encodeURIComponent(article.hero)}` : `${origin}/share.jpg`;
  const meta = [
    ['property', 'og:site_name', SITE],
    ['property', 'og:type', article ? 'article' : 'website'],
    ['property', 'og:url', `${origin}${pathname}`],
    ['property', 'og:title', article ? title : `${SITE}: ${TAGLINE}`],
    ['property', 'og:description', description],
    ['property', 'og:image', image],
    ['property', 'og:image:width', CARD.width],
    ['property', 'og:image:height', CARD.height],
    ['name', 'description', description],
    ['name', 'twitter:card', 'summary_large_image'],
    ...(article && !article.listed ? [['name', 'robots', 'noindex']] : []),
  ];
  return [
    `<title>${escapeHtml(article ? `${title} | ${SITE}` : SITE)}</title>`,
    ...meta.map(([kind, name, content]) => `<meta ${kind}="${name}" content="${escapeHtml(content)}" />`),
  ].join('\n    ');
}

/** Answers any page address with index.html and that page's tags. */
export function servePage(indexPath) {
  return async (req, res) => {
    const html = await fs.promises.readFile(indexPath, 'utf8');
    let article = null;
    const id = req.path.match(ARTICLE_PATH)?.[1];
    if (id) {
      // The page itself loads its article through the API, so it works without its preview.
      article = await findArticle(id).catch((error) => {
        console.error('[link-preview]', error?.message ?? error);
        return null;
      });
    }
    const proto = String(req.headers['x-forwarded-proto'] ?? req.protocol).split(',')[0].trim();
    const tags = previewTags({ origin: `${proto}://${req.headers.host}`, pathname: req.path, article });
    res.set('Cache-Control', 'no-cache');
    res.type('html').send(html.replace(/<title>[^<]*<\/title>/, () => tags));
  };
}

/** The article's lead photo cropped to the shape previews use, as a JPEG (not every app reads WebP). */
export async function serveCard(req, res, next) {
  try {
    const article = await findArticle(req.params.id).catch(() => null);
    if (!article?.hero) return res.redirect('/share.jpg');
    const root = getArticleImagesRoot();
    const file = path.join(root, path.basename(article.slug), path.basename(article.hero));
    const card = await sharp(file).resize({ ...CARD, fit: 'cover', position: sharp.strategy.attention }).flatten({ background: '#090c14' }).jpeg({ quality: 82 }).toBuffer();
    res.set('Cache-Control', 'public, max-age=86400').type('jpeg').send(card);
  } catch (error) {
    if (error?.message?.includes('missing')) return res.redirect('/share.jpg');
    next(error);
  }
}
