import fs from 'fs';
const J=f=>JSON.parse(fs.readFileSync(f));
const plain=t=>String(t??'').replace(/\[([^\]]+)\]\(\d+\)/g,'$1');
const art=a=>[plain(a.intro),...a.sections.map(s=>[plain(s.heading),s.paragraphs.map(p=>plain(p.text??p)).join('\n\n')]),plain(a.conclusion)];
const runs={b:J('runs/g420.json'),c:J('runs/g420p2.json'),d:J('runs/dsold.json')};
const out=J('../set.json').map((s,i)=>{const v={a:{headline:s.old.headline,article:art(s.old)}};
 for(const k in runs){const r=runs[k].find(r=>r.claim===s.claim); if(!r?.article){console.log('missing',k,s.claim,r?.error);continue} v[k]={headline:r.head.headline,article:art(r.article)}}
 return {id:'r1-'+String(i+1).padStart(2,'0'),claim:s.claim,v}});
fs.writeFileSync('data.json','[\n'+out.map(o=>JSON.stringify(o)).join(',\n')+'\n]\n'); console.log(out.length,fs.statSync('data.json').size);
