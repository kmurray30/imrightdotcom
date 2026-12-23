// node lab.mjs <run> body=<prompt> bm=<model> head=<prompt> hm=<model> [from=<run>] [claims=a,b]
import fs from 'fs';
const R=new URL('../../../',import.meta.url).href;
const { generateArticle }=await import(R+'pipeline/stages/tabloid_generator/index.js');
const { callGrokJson }=await import(R+'lib/grok.js');
const { testimonyLines }=await import(R+'lib/testimony.js');
const M={ds:'deepinfra:deepseek-ai/DeepSeek-V4.1-Flash-1214'};
const [run,...kv]=process.argv.slice(2); const o=Object.fromEntries(kv.map(k=>k.split('=')));
const set=JSON.parse(fs.readFileSync(o.set??'../set.json')).filter(s=>!o.claims||o.claims.split(',').some(c=>s.claim.includes(c)));
const P=(n)=>fs.readFileSync(`prompts/${n}.txt`,'utf8').trim();
const plain=(t)=>String(t??'').replace(/\[([^\]]+)\]\(\d+\)/g,'$1');
const from=o.from?JSON.parse(fs.readFileSync(`runs/${o.from}.json`)):null;
const res=await Promise.all(set.map(async s=>{ try{
  let article=from?.find(f=>f.claim===s.claim)?.article; const t=Date.now();
  article??=(await generateArticle(s.claim,s.extracted,null,{systemPrompt:P(o.body),model:M[o.bm]??o.bm,testimony:s.testimony})).article; const tb=Date.now()-t;
  const told=testimonyLines(s.testimony);
  const user=[`Claim: ${s.claim}`,...(told?[`What the claimant told us (the funniest specifics are here; if the claim is about themselves, they are "you" or "local genius" and the like, and nobody's gender is guessed):\n${told}`]:[]),`Intro: ${plain(article.intro)}`,...article.sections.map(x=>`## ${x.heading}\n${x.paragraphs.map(p=>plain(p.text??p)).join(' ')}`)].join('\n\n');
  const t1=Date.now(); const {parsed}=await callGrokJson([{role:'system',content:P(o.head)},{role:'user',content:user}],{model:M[o.hm]??o.hm,reasoning_effort:'low',response_format:{type:'json_object'},callerName:'lab_head'});
  return {claim:s.claim,article,head:parsed,ms:[tb,Date.now()-t1]};
 }catch(e){return {claim:s.claim,error:e.message}} }));
fs.writeFileSync(`runs/${run}.json`,JSON.stringify(res,null,1));
for(const r of res) console.log(`${r.claim} | ${r.error??r.ms}\n    own: ${r.article?.headline}\n    ->   ${r.head?.headline}`);
process.exit(0);
