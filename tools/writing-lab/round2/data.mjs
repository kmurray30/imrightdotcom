import fs from 'fs';const J=f=>JSON.parse(fs.readFileSync(f));const plain=t=>String(t??'').replace(/\[([^\]]+)\]\(\d+\)/g,'$1');
const art=a=>[plain(a.intro),...a.sections.map(s=>[plain(s.heading),s.paragraphs.map(p=>plain(p.text??p)).join('\n\n')]),plain(a.conclusion)];
const run=J('runs/r2.json');const title=t=>t.trim().replace(/([^.])\.$/,(m,c,i,all)=>/[.?!] /.test(all)?m:c);
const out=J('set.json').map((s,i)=>{const r=run.find(r=>r.claim===s.claim);return {id:'r2-'+String(i+1).padStart(2,'0'),claim:s.claim,v:{a:{headline:s.old.headline,article:art(s.old)},b:{headline:title(r.simple),article:art(r.article)},c:{headline:title(r.reason),article:art(r.article)},d:{headline:title(r.angle),article:art(r.angleArticle)}}}});
fs.writeFileSync('data.json','[\n'+out.map(o=>JSON.stringify(o)).join(',\n')+'\n]\n');console.log(out.length);
