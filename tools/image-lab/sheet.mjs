/** Contact sheet for a run: node tools/image-lab/sheet.mjs <run-name> <out.html>, then strips the
 * embedded thumbnails from the run's JSON (page links stay), so run it once per run. */
import fs from 'fs';
const [name, out] = process.argv.slice(2);
const file = new URL(`runs/${name}.json`, import.meta.url);
const d = JSON.parse(fs.readFileSync(file, 'utf8'));
const FULL = 'openai gpt-6-luna', PICK = 'openai gpt-6-luna (quick)';
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const color = (n) => (n == null ? '#555' : `hsl(${n * 12},85%,50%)`);
const s = d.summary.find((x) => x.judge === PICK);
fs.writeFileSync(out, `<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width"><title>Image test: ${esc(name)}</title><style>
body{font:14px system-ui;background:#111;color:#ddd;margin:16px}h2{margin:26px 0 2px;font-size:17px}.q{color:#9ab;margin:0 0 8px}.row{display:flex;flex-wrap:wrap;gap:8px}figure{margin:0;width:156px}img{height:112px;width:150px;object-fit:cover;border:3px solid;border-radius:6px}.win img{outline:3px solid #fff;outline-offset:2px}figcaption{font-size:11px;color:#999;margin-top:4px}.win figcaption b{color:#fff}</style>
<h1>Image test: ${esc(name)}</h1><p>White outline = the picture the site would use. Border = how well it shows the search (green 10, red 0). "Hero" = how good it would look big. One Google search per claim plus two free Pixabay ones. Judge: ${s.medianMs} ms typical, ${s.maxMs} ms worst.</p>
${d.rows.map((r) => `<h2>${esc(r.claim)}${r.headline ? '' : ' <small>(no headline given)</small>'}</h2><p class=q>Google + Pixabay: "${esc(r.searches.stretch)}"${r.searches.second ? ` &nbsp; Google again: "${esc(r.searches.second)}"` : ''} &nbsp; Pixabay fallback: "${esc(r.searches.safe)}"<br>Wish list, for judging only: ${(r.searches.ideal ?? []).map(esc).join(' · ')}</p><div class=row>${r.images.map((h, i) => { const win = r.verdicts[PICK].pick === i; const q = r.verdicts[PICK].scores?.[i]; const v = q?.sees ? q : r.verdicts[FULL].scores?.[i]; return `<figure class="${win ? 'win' : ''}"><a href="${esc(h.page)}" target=_blank><img src="${h.data}" style="border-color:${color(v?.fit)}"></a><figcaption>${win ? `<b>${r.verdicts[PICK].fallback ? 'FALLBACK' : 'WINNER'}</b> · ` : ''}fit ${v?.fit ?? '?'} · hero ${v?.hero ?? '?'}<br>${esc(h.domain.replace('www.', ''))}<br>${esc(v?.sees)}${v?.words ? `<br>words: “${esc(v.words)}”` : ''}</figcaption></figure>`; }).join('')}</div>`).join('')}`);
for (const r of d.rows) for (const h of r.images) delete h.data;
fs.writeFileSync(file, JSON.stringify(d, null, 1));
