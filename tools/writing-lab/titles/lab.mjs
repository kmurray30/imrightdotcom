// One stream per claim (plan, then body). As soon as the plan is in: a title from it, and five to choose from
// (by the model, and by Jev). When the body is done: a title from the whole article.
import fs from 'fs';
import { TypeSafeClient, choice } from '../../../node_modules/@typesafe-ai/sdk/dist/index.mjs';
const R=new URL('../../../',import.meta.url).href;const {generateArticle}=await import(R+'pipeline/stages/tabloid_generator/index.js');const {callGrokJson}=await import(R+'lib/grok.js');const {parsePartialJson}=await import(R+'lib/partial-json.js');
const P=n=>fs.readFileSync(`prompts/${n}.txt`,'utf8').trim();const plain=t=>String(t??'').replace(/\[([^\]]+)\]\(\d+\)/g,'$1');
const costs={};const real=globalThis.fetch;
globalThis.fetch=async(u,o)=>{const r=await real(u,o);const kind=globalThis.kindOf?.(o?.body);if(kind)r.clone().text().then(t=>{let us=null;if(t.startsWith('data:')){for(const l of t.split('\n'))if(l.startsWith('data:')&&l.includes('"usage"'))us=JSON.parse(l.slice(5)).usage??us}else us=JSON.parse(t).usage;const c=costs[kind]??=[];c.push([us.prompt_tokens,us.completion_tokens,us.estimated_cost])}).catch(()=>{});return r};
const heads={title:P('title').slice(0,40),five:P('five').slice(0,40),pick:P('pick').slice(0,40)};
let full=new Set();globalThis.kindOf=b=>{if(typeof b!=='string')return null;const m=JSON.parse(b).messages;if(!m)return null;const s=m[0].content;if(s.startsWith(heads.five))return'five';if(s.startsWith(heads.pick))return'pick';if(s.startsWith(heads.title))return m[1].content.includes('\n## ')?'titleFull':'titlePlan';return'stream'};
const ask=async(p,user)=>(await callGrokJson([{role:'system',content:P(p)},{role:'user',content:user}],{reasoning_effort:'low',response_format:{type:'json_object'},callerName:'lab'})).parsed;
const jev=new TypeSafeClient({apiKey:process.env.JEV_API_KEY.trim(),defaultModel:'jev-latest',logLevel:'error'});
export const jevPick=async list=>{const q=choice(P('pick').split('\n\n')[1].replace(/^You run/,'Which of these headlines would the editor run? They run'),Object.fromEntries(list.map((h,i)=>['h'+(i+1),h])));const a=(await jev.systemOne({state:{site:'bad-faith cases for silly claims'},questions:{q}})).answers.q;return {pick:Number(a.choice.slice(1)),p:a.probabilities}};
if(import.meta.main){
const had=fs.existsSync('runs/r3.json')?JSON.parse(fs.readFileSync('runs/r3.json')).filter(r=>!r.error):[];const set=JSON.parse(fs.readFileSync('set.json')).filter(s=>!had.some(h=>h.claim===s.claim));
const res=await Promise.all(set.map(async s=>{const o={claim:s.claim,ms:{}};const t0=performance.now();const at=()=>Math.round(performance.now()-t0);try{
 let early=null;
 const fromPlan=async plan=>{const u=`Claim: ${s.claim}\n\nThe article's theory: ${plan.theory}\n\nIts best facts:\n${plan.facts.map(f=>'- '+f).join('\n')}\n\nIts sections:\n${plan.sections.map(f=>'- '+f).join('\n')}`;const b=performance.now();
  await Promise.all([ask('title',u).then(r=>{o.planTitle=r.headline;o.ms.planTitle=Math.round(performance.now()-b)}),
   ask('five',u).then(async r=>{o.five=r.headlines;o.ms.five=Math.round(performance.now()-b);const c=performance.now();
    await Promise.all([ask('pick',`Claim: ${s.claim}\n\n${o.five.map((h,i)=>`${i+1}. ${h}`).join('\n')}`).then(p=>{o.llm=Number(p.pick);o.ms.llm=Math.round(performance.now()-c)}),jevPick(o.five).then(p=>{o.jev=p.pick;o.jevP=p.p;o.ms.jev=Math.round(performance.now()-c)})])})])};
 let raw;const r=await generateArticle(s.claim,s.extracted,null,{systemPrompt:P('stream'),onRawCapture:x=>raw=x.rawOutput,onText:t=>{o.ms.first??=at();
  if(!early&&t.includes('"article"')){o.plan=parsePartialJson(t).plan;o.ms.plan=at();early=fromPlan(o.plan)}
  if(!o.ms.intro&&t.includes('"article"')&&t.slice(t.indexOf('"article"')).includes('"sections"'))o.ms.intro=at()}});
 o.ms.done=at();o.article=r.article;await early;
 const b=performance.now();o.fullTitle=(await ask('title',[`Claim: ${s.claim}`,`Intro: ${plain(o.article.intro)}`,...o.article.sections.map(x=>`## ${x.heading}\n${x.paragraphs.map(q=>plain(q.text??q)).join(' ')}`)].join('\n\n'))).headline;o.ms.fullTitle=Math.round(performance.now()-b);
}catch(e){o.error=String(e.stack).slice(0,300)}return o}));
fs.writeFileSync('runs/r3.json',JSON.stringify([...had,...res],null,1));await new Promise(r=>setTimeout(r,500));fs.writeFileSync('runs/costs.json',JSON.stringify(costs));
for(const o of res){console.log(`\n${o.claim} ${o.error??''}\n [${o.plan?.theory}]\n plan ${o.planTitle}\n full ${o.fullTitle}`);o.five?.forEach((h,i)=>console.log(`   ${i+1}${o.llm===i+1?' LLM':''}${o.jev===i+1?' JEV':''} ${h}`))}
const med=k=>{const v=res.map(r=>r.ms[k]).filter(Boolean).sort((a,b)=>a-b);return `${k} ${v[v.length>>1]}`};console.log(['first','plan','intro','done','planTitle','five','llm','jev','fullTitle'].map(med).join(' | '));
for(const [k,v] of Object.entries(costs))console.log(k,v.length,[0,1,2].map(i=>(v.reduce((a,x)=>a+x[i],0)/v.length).toFixed(i===2?6:0)).join(' '));
console.log('sections',res.map(r=>r.article?.sections.length),'links',res.map(r=>new Set(JSON.stringify(r.article?.sections??'').match(/\]\(\d+\)/g)).size));process.exit(0)}
