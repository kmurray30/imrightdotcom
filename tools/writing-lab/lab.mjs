// node lab.mjs <run> body=<prompt> head=<prompt|old> [effort=none] [claims=a,b]
import fs from 'fs'; import { foldArticle } from './fold.mjs';
const R=new URL('../../',import.meta.url).href;
const { generateArticle }=await import(R+'pipeline/stages/tabloid_generator/index.js');
const { callGrokJson }=await import(R+'lib/grok.js');
const { testimonyLines }=await import(R+'lib/testimony.js');
const [run,...kv]=process.argv.slice(2); const o=Object.fromEntries(kv.map(k=>k.split('=')));
const set=JSON.parse(fs.readFileSync('set.json')).filter(s=>!o.claims||o.claims.split(',').some(c=>s.claim.includes(c)));
const P=(n)=>fs.readFileSync(`prompts/${n}.txt`,'utf8');
const plain=(t)=>String(t??'').replace(/\[([^\]]+)\]\(\d+\)/g,'$1');
export const text=(a)=>[plain(a.intro),...a.sections.map(s=>`## ${s.heading}\n${s.paragraphs.map(p=>plain(p.text??p)).join(' ')}`),plain(a.conclusion)].join('\n\n');
const from=o.from?JSON.parse(fs.readFileSync(`runs/${o.from}.json`)):null;
const res=await Promise.all(set.map(async s=>{ const t0=Date.now(); try{
  let article=from?.find(f=>f.claim===s.claim)?.article, tb=0;
  if(article&&o.unlinked){}
  if(!article){ article=(await generateArticle(s.claim,s.extracted,null,{systemPrompt:P(o.body),testimony:s.testimony})).article; tb=Date.now()-t0; article=foldArticle(article); }
  const t1=Date.now(); const told=testimonyLines(s.testimony);
  const msgs=[{role:'system',content:P(o.head)},{role:'user',content:`Claim: ${s.claim}${told?`\n\nWhat the claimant told us:\n${told}`:''}\n\n${text(article)}`}];
  const sets=await Promise.all([1,2].map(()=>callGrokJson(msgs,{callerName:'lab_head',...(o.effort&&{reasoning_effort:o.effort})}).then(r=>r.parsed.candidates,()=>[])));
  const cands=[...new Set(sets.flat())].filter(c=>c.split(/\s+/).length<=16&&!P(o.head).includes(c.replace(/\.$/,'')));
  const votes=await Promise.all([1,2,3].map(async k=>{ const ord=cands.map((_,i)=>i).sort((x,y)=>((x*7919+k*101)%97)-((y*7919+k*101)%97)); const {parsed:jd}=await callGrokJson([{role:'system',content:P(o.judge??'judge2')},{role:'user',content:`Claim: ${s.claim}\n\n`+ord.map((i,p)=>`${p+1}. ${cands[i]}`).join('\n')}],{callerName:'lab_judge',...(o.jeffort&&{reasoning_effort:o.jeffort})}); const v=[]; ord.forEach((i,p)=>v[i]=+jd.scores[p+1]||0); return v; }));
  const ranked=cands.map((c,i)=>[+(votes.reduce((q,v)=>q+v[i],0)/3).toFixed(1),c]).sort((x,y)=>y[0]-x[0]||x[1].length-y[1].length);
  const parsed={best:ranked[0][1],candidates:ranked.map(r=>r.join(' | '))};
  return {claim:s.claim,old:s.old.headline,head:parsed,article,ms:[tb,Date.now()-t1]};
 }catch(e){return {claim:s.claim,error:e.message}} }));
fs.mkdirSync('runs',{recursive:true}); fs.writeFileSync(`runs/${run}.json`,JSON.stringify(res,null,1));
for(const r of res){ console.log(`\n=== ${r.claim} ${r.error??r.ms}\nOLD  ${r.old}\nBEST ${r.head?.best}`); for(const c of r.head?.candidates??[]) console.log('   -',c); }
process.exit(0);
