/**
 * The hero photo picker (lib/hero-photo) with the real cache (a temporary folder) and a fake
 * internet: Serper, Pixabay, OpenAI, Commons and the photo sites are all answered here.
 *
 * Needs `--experimental-test-module-mocks` (see package.json's test:unit).
 */

import { test, mock, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { DatabaseSync } from 'node:sqlite';
import sharp from 'sharp';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'imright-hero-'));
process.env.IMAGE_CACHE_DIR = path.join(root, 'cache');
Object.assign(process.env, { SERPER_API_KEY: 'test', OPENAI_API_KEY: 'test', DEEPINFRA_API_KEY: 'test', PIXABAY_API_KEY: 'test' });

// A cache from before captions, credits and Google photos existed, as on the live site's volume.
fs.mkdirSync(process.env.IMAGE_CACHE_DIR, { recursive: true });
const old = new DatabaseSync(path.join(process.env.IMAGE_CACHE_DIR, 'pixabay-cache.sqlite'));
old.exec(`CREATE TABLE images (id INTEGER PRIMARY KEY, tags TEXT, metadata TEXT NOT NULL, metadata_fetched_at INTEGER NOT NULL,
  file_path TEXT, file_size_bytes INTEGER, downloaded_at INTEGER, last_used_at INTEGER);`);
old.close();

const PLAN = { kind: 'D', query: 'moon cheese', subject: 'moon', point: 'the moon is made of cheese', ideal: ['cheese moon'] };
const realGrok = await import('../grok.js');
mock.module(import.meta.resolve('../grok.js'), {
  namedExports: { ...realGrok, callGrokJson: async () => ({ parsed: await internet.plan(), rawContent: '' }) },
});
const realEmbeddings = await import('../embeddings.js');
mock.module(import.meta.resolve('../embeddings.js'), {
  namedExports: {
    ...realEmbeddings,
    embedText: async () => {
      throw new Error('no model in tests');
    },
  },
});

const photo = await sharp({ create: { width: 40, height: 30, channels: 3, background: '#cc8800' } }).jpeg().toBuffer();
const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
const COMMONS = 'https://upload.wikimedia.org/wikipedia/commons/3/30/CheeseMoon.jpg?utm_source=commons.wikimedia.org';
const google = (n) => ({
  imageUrl: `https://images.pexels.com/photos/${n}/pexels-photo-${n}.jpeg?cs=tinysrgb&w=500`,
  thumbnailUrl: `https://encrypted-tbn0.gstatic.com/${n}`,
  link: `https://www.pexels.com/photo/${n}/`,
  domain: 'www.pexels.com',
  title: `Photo ${n}`,
});
const verdict = (best, finalists) => ({ best, finalists: finalists.map((f) => ({ sees: 'a round cheese', words: '', clash: false, type: 'photo', fit: 8, hero: 8, ...f })) });

let internet;
let calls;
beforeEach(() => {
  calls = { serper: 0, pixabay: 0, judge: 0, captions: 0, downloads: [] };
  internet = {
    plan: () => PLAN,
    serper: () => ({ images: [{ ...google(1), imageUrl: COMMONS, domain: 'commons.wikimedia.org', link: 'https://commons.wikimedia.org/wiki/File:CheeseMoon.jpg' }, google(2)] }),
    pixabay: () => ({ hits: [{ id: 77, tags: 'moon, night', user: 'skyfan', pageURL: 'https://pixabay.com/photos/77/', webformatURL: 'https://pixabay.com/get/77_640.jpg' }] }),
    judge: () => verdict(1, [{ n: 1 }, { n: 2, hero: 6, sees: 'a yellow full moon' }]),
    download: () => new Response(photo),
  };
});
globalThis.fetch = async (input, init) => {
  const url = String(input);
  if (url.includes('google.serper.dev')) return (calls.serper += 1), json(internet.serper());
  if (url.includes('pixabay.com/api')) return (calls.pixabay += 1), json(internet.pixabay());
  if (/api\.(openai|deepinfra)\.com/.test(url)) {
    const body = JSON.parse(init.body);
    const captions = body.response_format.json_schema.name === 'captions';
    calls[captions ? 'captions' : 'judge'] += 1;
    calls.images = body.messages[0].content.filter((part) => part.type === 'image_url').length;
    const answer = captions ? { images: Array.from({ length: calls.images }, (_, i) => ({ n: i + 1, sees: 'an orange square', words: '', type: 'photo' })) } : internet.judge(url);
    if (answer instanceof Response) return answer;
    return json({ choices: [{ message: { content: JSON.stringify(answer) } }], usage: { prompt_tokens: 1000, completion_tokens: 100 } });
  }
  if (url.includes('commons.wikimedia.org/w/api.php')) {
    return json({ query: { pages: [{ imageinfo: [{ extmetadata: { Artist: { value: '<a href="//x">Jane &amp; Co</a>' }, LicenseShortName: { value: 'CC BY-SA 4.0' }, LicenseUrl: { value: 'https://creativecommons.org/licenses/by-sa/4.0' } } }] }] } });
  }
  if (/gstatic|_340/.test(url)) return new Response(photo);
  calls.downloads.push(url);
  return internet.download(url);
};

const { pickHeroPhoto, stockPhotoCache } = await import('../hero-photo/index.js');
const { rank, searchQuery } = await import('../hero-photo/picker.js');
const cache = await import('../image-cache.js');

test('finds a photo in Google, Pixabay and saves the winner with its credit', async () => {
  const picked = await pickHeroPhoto('the moon is made of cheese');
  assert.ok(picked.photo.id < 0, 'a Google photo has an id that cannot be a Pixabay one');
  assert.ok(fs.existsSync(picked.photo.filePath));
  assert.deepEqual(picked.photo.credit, {
    site: 'Wikimedia Commons',
    url: 'https://commons.wikimedia.org/wiki/File:CheeseMoon.jpg',
    by: 'Jane & Co',
    license: 'CC BY-SA 4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0',
    required: true,
  });
  assert.equal(calls.images, 3, 'two from Google, and the Pixabay one both searches found, once');
  assert.match(calls.downloads[0], /Special:FilePath\/CheeseMoon\.jpg\?width=1280$/);
  assert.equal(picked.usage.costUsd, (1000 * 0.1 + 100 * 0.5) / 1e6);
  assert.equal(picked.details.photos[0].sees, 'a round cheese');

  // Afterwards the good runner-up is kept too, and from then on it is offered from the cache.
  calls.downloads = [];
  await stockPhotoCache(picked);
  assert.equal(calls.downloads.length, 1);
  assert.match(calls.downloads[0], /images\.pexels\.com\/photos\/2\/.*w=1200/);
  const offered = await cache.findCachedPhotos('full moon', 3);
  assert.deepEqual(offered.map((p) => p.caption), ['a yellow full moon']);
  assert.deepEqual(await cache.findCachedPhotos('round cheese', 3), [], 'a photo that just led an article rests');
});

test('the same search is not paid for twice', async () => {
  await pickHeroPhoto('the moon is made of cheese');
  assert.equal(calls.serper, 0);
  assert.equal(calls.pixabay, 0);
  assert.equal(calls.judge, 1);
});

test('when both judges are down, Google’s first photo is used', async () => {
  internet.plan = () => ({ ...PLAN, query: 'moon rock' });
  internet.serper = () => ({ images: [google(5), google(6)] });
  internet.judge = () => json({ error: 'down' }, 500);
  const picked = await pickHeroPhoto('the moon is a rock');
  assert.equal(calls.judge, 4);
  assert.equal(picked.photo.id, cache.googlePhotoId(google(5).imageUrl));
  assert.match(picked.details.judgeFailed, /500/);
});

test('a refused OpenAI key is not tried twice: the backup judge chooses', async () => {
  internet.plan = () => ({ ...PLAN, query: 'moon stone' });
  internet.serper = () => ({ images: [google(15), google(16)] });
  internet.judge = (url) => (url.includes('api.openai') ? json({ error: 'bad key' }, 401) : verdict(2, [{ n: 2 }]));
  const picked = await pickHeroPhoto('the moon is a stone');
  assert.equal(calls.judge, 2);
  assert.equal(picked.photo.id, cache.googlePhotoId(google(16).imageUrl));
  assert.equal(picked.details.judgeFailed, undefined);
});

test('a winner that cannot be downloaded gives way to the next best', async () => {
  internet.plan = () => ({ ...PLAN, query: 'moon lamp' });
  internet.serper = () => ({ images: [google(7), google(8)] });
  internet.judge = () => verdict(1, [{ n: 1 }, { n: 2, hero: 7 }]);
  internet.download = (url) => (url.includes('/7/') ? new Response('', { status: 403 }) : new Response(photo));
  const picked = await pickHeroPhoto('the moon is a lamp');
  assert.equal(picked.photo.id, cache.googlePhotoId(google(8).imageUrl));
});

test('no photo when nothing found has to do with the claim, or the search writer fails', async () => {
  internet.plan = () => ({ ...PLAN, query: 'moon tax' });
  internet.judge = () => verdict(1, [{ n: 1, fit: 1 }, { n: 2, fit: 0 }]);
  assert.equal((await pickHeroPhoto('the moon is a tax')).photo, null);
  internet.plan = () => {
    throw new Error('out of credits');
  };
  const failed = await pickHeroPhoto('the moon is a tax');
  assert.equal(failed.photo, null);
  assert.equal(failed.details.error, 'out of credits');
});

test('it gives up at the deadline, and does nothing without a Serper key', async () => {
  internet.plan = () => new Promise(() => {});
  const slow = pickHeroPhoto('slow', { deadlineMs: 30 });
  assert.equal(await Promise.race([slow.then((p) => p?.photo ?? null), new Promise((r) => setTimeout(r, 2000, 'late'))]), null);
  delete process.env.SERPER_API_KEY;
  assert.equal(await pickHeroPhoto('no key'), null);
  process.env.SERPER_API_KEY = 'test';
});

test('photos without a caption get one', async () => {
  const [found] = await cache.findPixabayPhotos('moon', 1);
  await cache.getPhotoFile(found.id);
  await stockPhotoCache(null);
  assert.equal(calls.captions, 1);
  assert.equal(cache.photosWithoutCaption(10).length, 0);
});

test('a hero already on the page is not used again for a section', async () => {
  const [found] = await cache.findPixabayPhotos('moon', 1);
  assert.equal((await cache.getCachedImage({ simpleQuery: 'moon' })).id, found.id);
  assert.equal(await cache.getCachedImage({ simpleQuery: 'moon', excludeId: found.id }), null);
});

test('photo addresses: a sensible size from each site, and Commons names', () => {
  const [unsplash] = cache.downloadUrls('https://images.unsplash.com/photo-1?fm=jpg&w=3000');
  assert.match(unsplash, /photo-1\?.*w=1200/);
  assert.equal(cache.commonsFile('https://thumb.wikimedia.org/wikipedia/commons/thumb/7/72/A_%C5%BCur.jpg/1280px-A_%C5%BCur.jpg'), 'A_żur.jpg');
  assert.equal(cache.commonsFile('https://upload.wikimedia.org/wikipedia/en/7/72/Logo.jpg'), null);
});

test('ranking: a funny fitting photo beats a dull exact one; misleading words lose to both', () => {
  const s = (fit, hero, more) => ({ fit, hero, type: 'photo', ...more });
  assert.ok(rank(s(7, 8)) > rank(s(10, 5)));
  assert.ok(rank(s(5, 5)) > rank(s(10, 9, { type: 'art' })));
  assert.ok(rank(s(3, 3)) > rank(s(10, 10, { clash: true })));
  assert.equal(searchQuery({ subject: 'cat', query: '"cat in a big glass jar"' }), 'cat');
  assert.equal(searchQuery({ subject: 'cat', query: '“cat jar”' }), 'cat jar');
});
