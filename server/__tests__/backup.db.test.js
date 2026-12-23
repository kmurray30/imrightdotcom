/** The site's daily backup can be read back and restored. Needs DATABASE_URL. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import pg from 'pg';

const skip = !process.env.DATABASE_URL && 'needs DATABASE_URL';

test('a backup has every row, leaves the Wikipedia tables out, and shows when it is damaged', { skip }, async () => {
  const { backUpSiteData, readBackup } = await import('../data/backup.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'backup-'));
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  const claim = 'tabs\tnew\nlines \\. and "quotes" — ünïcode';
  const { rows: [user] } = await client.query('INSERT INTO users DEFAULT VALUES RETURNING id');
  try {
    await client.query("INSERT INTO articles (owner_user_id, claim_text, article_data, is_public) VALUES ($1, $2, '{}', false)", [user.id, claim]);
    const { file, counts } = await backUpSiteData({ dir });
    assert.deepEqual(await readBackup(file), counts);
    assert.ok(counts['public.articles'] >= 1 && counts['public.users'] >= 1);
    assert.ok(!Object.keys(counts).some((name) => name.includes('wiki_')));
    const text = zlib.gunzipSync(fs.readFileSync(file)).toString();
    assert.ok(text.includes('tabs\\tnew\\nlines \\\\. and "quotes" — ünïcode'));

    const cut = path.join(dir, 'cut.gz');
    fs.writeFileSync(cut, fs.readFileSync(file).subarray(0, -200));
    await assert.rejects(readBackup(cut));
    for (let day = 1; day <= 9; day++) fs.writeFileSync(path.join(dir, `site-2020-01-0${day}.sql.gz`), 'old');
    await backUpSiteData({ dir });
    const kept = fs.readdirSync(dir).filter((name) => name.startsWith('site-'));
    assert.equal(kept.length, 7);
    assert.ok(kept.includes(path.basename(file)));
  } finally {
    await client.query('DELETE FROM users WHERE id = $1', [user.id]);
    await client.end();
    fs.rmSync(dir, { recursive: true });
  }
});
