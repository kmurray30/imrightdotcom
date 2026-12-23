// Scores titles out of 5 the way the editor would, from the titles they've scored (ratings.json).
// `node judge.mjs` checks it: each claim's titles are scored with that claim's own ratings left out.
import fs from 'fs';
const {callGrokJson}=await import('../../../lib/grok.js');
export const ratings=JSON.parse(fs.readFileSync(new URL('./ratings.json',import.meta.url)));
const WORDS={1:'bad',2:'weak',3:'eh',4:'good',5:'great'};
const LESSONS=`What decides it for them:
- They get it on the first read, in normal spoken order. Anything squeezed or riddle-like is a 1.
- It says the claim, in simple words, about something people have feelings about.
- The second half follows straight from the claim: a cause, a motive, or proof anyone can picture. A random fact, date, number or name they've never heard of drags it down.
- It could be true: nothing made up about people the article can't know.
- Simple and plain often beats clever. Dull, or the claim with nothing added to it, is a 2 or 3.`;
export function judgePrompt(examples,{lessons=true,withExamples=true}={}){
 const list=[5,4,3,2,1].flatMap(s=>{const l=examples.filter(r=>r.score===s);return l.length?[`${s} (${WORDS[s]}):\n`+l.map(r=>`- "${r.title}" (claim: ${r.claim})${r.comment?` They said: ${r.comment.replace(/\s+/g,' ').slice(0,160)}`:''}`).join('\n')]:[]}).join('\n\n');
 return [`You score headlines for a site whose readers enjoy bad-faith cases for silly claims. Score them the way its editor would, from 1 to 5, decimals allowed: 5 great, 4 good, 3 eh, 2 weak, 1 bad.`,...(lessons?[LESSONS]:[]),...(withExamples?[`Headlines the editor has scored:\n\n${list}`]:[]),`Return JSON: {"scores": [one number per headline, in the order given]}. Use the whole range, and no two headlines for one claim get the same score.`].join('\n\n')}
export async function judge(claim,titles,examples=ratings,opts={}){
 const {parsed}=await callGrokJson([{role:'system',content:judgePrompt(examples,opts)},{role:'user',content:`Claim: ${claim}\n\n${titles.map((t,i)=>`${i+1}. ${t}`).join('\n')}`}],{reasoning_effort:'low',response_format:{type:'json_object'},callerName:'judge',temperature:opts.temperature});
 return titles.map((_,i)=>Number(parsed.scores?.[i]))}
export const shuffled=l=>l.map(x=>[Math.random(),x]).sort((a,b)=>a[0]-b[0]).map(x=>x[1]);
/** The average of several goes, each with the titles in another order. */
export async function judgeAvg(claim,titles,goes=3,examples=ratings,opts={}){
 const sum=titles.map(()=>0);await Promise.all(Array.from({length:goes},async()=>{const o=shuffled(titles.map((_,i)=>i));const s=await judge(claim,o.map(i=>titles[i]),examples,opts);o.forEach((i,k)=>sum[i]+=s[k]/goes)}));return sum}
if(import.meta.main){
 const claims=[...new Set(ratings.map(r=>r.claim))];
 const variants={bare:{lessons:false,withExamples:false},lessons:{withExamples:false},examples:{lessons:false},both:{}};
 for(const [name,opts] of Object.entries(variants)){const all=[];
  await Promise.all(claims.map(async c=>{const mine=ratings.filter(r=>r.claim===c);const s=await judgeAvg(c,mine.map(r=>r.title),2,ratings.filter(r=>r.claim!==c),opts);mine.forEach((r,i)=>all.push({...r,s:s[i]}))}));
  const acc=(same)=>{let ok=0,n=0;for(const a of all)for(const b of all)if(a.score>b.score&&(!same||a.claim===b.claim)){n++;ok+=a.s>b.s?1:a.s===b.s?.5:0}return `${(100*ok/n).toFixed(0)}% of ${n}`};
  const top=claims.map(c=>{const m=all.filter(r=>r.claim===c);return m.reduce((a,b)=>b.s>a.s?b:a).score});const mean=claims.map(c=>{const m=all.filter(r=>r.claim===c);return m.reduce((a,r)=>a+r.score,0)/m.length});const avg=l=>(l.reduce((a,b)=>a+b,0)/l.length).toFixed(2);
  console.log(name.padEnd(9),'same claim',acc(true),'| any claim',acc(false),'| picks average',avg(top),'vs any title',avg(mean));
 }process.exit(0)}
