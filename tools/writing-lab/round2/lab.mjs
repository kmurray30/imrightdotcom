import fs from 'fs';
const R=new URL('../../../',import.meta.url).href;const imp=p=>import(R+p);
const { generateArticle }=await imp('pipeline/stages/tabloid_generator/index.js');const { callGrokJson }=await imp('lib/grok.js');
const { fetchWiki }=await imp('pipeline/stages/wiki_searcher/index.js');const { filterWiki }=await imp('pipeline/stages/wiki_filterer/index.js');const { extract }=await imp('pipeline/stages/ref_extractor/index.js');
const model='deepinfra:deepseek-ai/DeepSeek-V4.1-Flash-1214';
const P=n=>fs.readFileSync(`prompts/${n}.txt`,'utf8').trim();const plain=t=>String(t??'').replace(/\[([^\]]+)\]\(\d+\)/g,'$1');
const set=JSON.parse(fs.readFileSync('set.json'));const file='runs/r2.json';
const old=fs.existsSync(file)?JSON.parse(fs.readFileSync(file)):[];const redo=process.argv.slice(2);
const ask=async(sys,user,name)=>(await callGrokJson([{role:'system',content:sys},{role:'user',content:user}],{model,reasoning_effort:'low',response_format:{type:'json_object'},callerName:name})).parsed;
const head=(p,s,a)=>ask(P(p),[`Claim: ${s.claim}`,`Intro: ${plain(a.intro)}`,...a.sections.map(x=>`## ${x.heading}\n${x.paragraphs.map(q=>plain(q.text??q)).join(' ')}`)].join('\n\n'),'lab_head').then(r=>r.headline);
let wiki=Promise.resolve();const queued=f=>{const r=wiki.then(f);wiki=r.catch(()=>{});return r}; // MediaWiki: one at a time
const time=async(o,k,f)=>{const t=Date.now();const r=await f();o[k]=Date.now()-t;return r};
const res=await Promise.all(set.map(async s=>{const o=old.find(x=>x.claim===s.claim)??{claim:s.claim,ms:{}};try{
 const plainArt=(async()=>{o.article=o.article&&!redo.includes('body')?o.article:await time(o.ms,'body',async()=>(await generateArticle(s.claim,s.extracted,null,{model})).article);
  if(!o.simple||redo.includes('simple'))o.simple=await time(o.ms,'simple',()=>head('h_simple',s,o.article));
  if(!o.reason||redo.includes('reason'))o.reason=await time(o.ms,'reason',()=>head('h_reason',s,o.article));})();
 const angled=(async()=>{if(!o.angleArticle||redo.includes('angle')){
   const cites=Object.values(s.extracted).flat().map(c=>`- ${c.article_title}: ${String(c.content||c.title).slice(0,350)}`).join('\n');
   o.plan=await time(o.ms,'plan',()=>ask(P('angle'),`Claim: ${s.claim}\n\nResearch so far:\n${cites}`,'lab_angle'));
   const c={topic:s.claim,search_queries:o.plan.search_queries.slice(0,5),angles:[{argument:o.plan.theory,search_queries:o.plan.search_queries.slice(0,5)}]};let deep={};
   for(let i=0;i<4;i++)try{deep=await queued(()=>time(o.ms,'research',async()=>{const w=await fetchWiki(c);const f=await filterWiki(c,w);return (await extract(c,f,{slug:null})).extracted}));break}catch(e){console.log('again',s.claim,e.message.slice(0,60));await new Promise(r=>setTimeout(r,7000))}
   o.deepSources=Object.values(deep).flat().length;
   o.angleArticle=await time(o.ms,'angleBody',async()=>(await generateArticle(`${s.claim}\n\nThe theory this article argues: ${o.plan.theory}`,{...deep,...s.extracted},null,{model,systemPrompt:P('body_angle')})).article);o.angle=null}
  if(!o.angle||redo.includes('anglehead'))o.angle=await time(o.ms,'angle',()=>ask(P('h_angle'),`Claim: ${s.claim}\n\nThe theory: ${o.plan.theory}\n\nIntro: ${plain(o.angleArticle.intro)}\n\n${o.angleArticle.sections.map(x=>`## ${x.heading}\n${x.paragraphs.map(q=>plain(q.text??q)).join(' ')}`).join('\n\n')}`,'lab_head').then(r=>r.headline));})();
 await Promise.all([plainArt,angled]);delete o.error}catch(e){o.error=e.message.slice(0,200)}return o}));
fs.writeFileSync(file,JSON.stringify(res,null,1));
for(const o of res){const s=set.find(s=>s.claim===o.claim);console.log(`\n${o.claim} ${o.error??''}\n A ${s.old.headline}\n 1 ${o.simple}\n 2 ${o.reason}\n 3 ${o.angle}\n   [${o.plan?.theory}] deep ${o.deepSources} ${JSON.stringify(o.ms)}`)}
process.exit(0);
