import fs from 'fs'; const R=new URL('../../',import.meta.url).href; const { callGrokJson }=await import(R+'lib/grok.js');
const [,,prompt,...runs]=process.argv; const P=fs.readFileSync(`prompts/${prompt}.txt`,'utf8');
const DS='deepinfra:deepseek-ai/DeepSeek-V4.1-Flash-1214', GLM='deepinfra:zai-org/GLM-5.3-Flash';
const J=[['ds',DS,undefined],['ds2',DS,undefined],['ds-low',DS,'low'],['glm',GLM,undefined]];
const pool={}; for(const r of runs) for(const x of JSON.parse(fs.readFileSync(`runs/${r}.json`))) if(x.head){ pool[x.claim]??=new Set([x.old]); x.head.candidates.forEach(c=>pool[x.claim].add(c)); pool[x.claim].old=x.old; }
const out={}; await Promise.all(Object.entries(pool).map(async([claim,set])=>{ const hs=[...set]; out[claim]={old:set.old,hs,s:{}};
 await Promise.all(J.map(async([n,model,eff],k)=>{ const ord=hs.map((h,i)=>i).sort((a,b)=>((a*7919+k*101)%97)-((b*7919+k*101)%97)); const t=Date.now(); try{ const {parsed}=await callGrokJson([{role:'system',content:P},{role:'user',content:`Claim: ${claim}\n\n`+ord.map((i,p)=>`${p+1}. ${hs[i]}`).join('\n')}],{model,callerName:'judge',...(eff&&{reasoning_effort:eff})}); const a=[]; ord.forEach((i,p)=>a[i]=+parsed.scores[p+1]); out[claim].s[n]=a; out[claim][n+'ms']=Date.now()-t; }catch(e){ console.log(n,claim,e.message.slice(0,80)); } })); }));
fs.writeFileSync(`runs/judged-${prompt}.json`,JSON.stringify(out,null,1));
const corr=(a,b)=>{const p=a.map((x,i)=>[x,b[i]]).filter(([x,y])=>x>=0&&y>=0);const m=i=>p.reduce((s,v)=>s+v[i],0)/p.length;const[mx,my]=[m(0),m(1)];return p.reduce((s,[x,y])=>s+(x-mx)*(y-my),0)/Math.sqrt(p.reduce((s,[x])=>s+(x-mx)**2,0)*p.reduce((s,[,y])=>s+(y-my)**2,0))};
for(const [a,b] of [['ds','ds2'],['ds','ds-low'],['ds','glm'],['ds-low','glm']]){const A=[],B=[];for(const o of Object.values(out)) if(o.s[a]&&o.s[b]) o.hs.forEach((_,i)=>{A.push(o.s[a][i]);B.push(o.s[b][i])}); console.log('agreement',a,b,corr(A,B).toFixed(2));}
for(const [c,o] of Object.entries(out)){ const names=Object.keys(o.s); const avg=o.hs.map((h,i)=>[names.reduce((s,n)=>s+(o.s[n][i]??5),0)/names.length,h,names.map(n=>o.s[n][i]).join('/')]).sort((a,b)=>b[0]-a[0]); console.log(`\n== ${c} (${names.map(n=>n+' '+o[n+'ms']).join(', ')})  old: ${avg.find(x=>x[1]===o.old)?.[0].toFixed(1)}`); for(const x of avg.slice(0,5)) console.log(' ',x[0].toFixed(1),x[2],x[1]); }
process.exit(0);
