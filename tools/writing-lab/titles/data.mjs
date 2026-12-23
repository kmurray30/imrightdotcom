import fs from 'fs';const plain=t=>String(t??'').replace(/\[([^\]]+)\]\(\d+\)/g,'$1');
const res=JSON.parse(fs.readFileSync('runs/r3.json')).filter(r=>!r.error);let seed=7;const rnd=()=>(seed=(seed*16807)%2147483647)/2147483647;
const key={};const title=t=>t.trim().replace(/([^.])\.$/,(m,c,i,all)=>/[.?!] /.test(all)?m:c);
const out=res.map((r,i)=>{const id='r3-'+String(i+1).padStart(2,'0');const by=new Map();
 for(const [w,h] of [['plan',r.planTitle],['full',r.fullTitle],['five-llm',r.five[r.llm-1]],['five-jev',r.five[r.jev-1]]]){const t=title(h);by.set(t,[...(by.get(t)??[]),w])}
 const list=[...by].map(x=>[rnd(),x]).sort((a,b)=>a[0]-b[0]).map(x=>x[1]);const a=r.article;
 const article=[plain(a.intro),...a.sections.map(s=>[plain(s.heading),s.paragraphs.map(p=>plain(p.text??p)).join('\n\n')]),plain(a.conclusion)];
 const v={};list.forEach(([h,w],n)=>{v['t'+(n+1)]={headline:h,article};key[id+'-t'+(n+1)]=w.join('+')});return{id,claim:r.claim,v}});
fs.writeFileSync('titles.json','[\n'+out.map(o=>JSON.stringify(o)).join(',\n')+'\n]\n');fs.writeFileSync('runs/key.json',JSON.stringify(key,null,1));console.log(out.length,Object.values(key).length);
