// Turns the feedback given before scores went out of 5 into ratings.json. Good/Eh/Bad become 4/3/1.
// Titles that only got a comment have a score guessed from it (`guessed`), for the editor to correct.
// node import.mjs <feedback.jsonl, one {id, data} per line>
import fs from 'fs';
const FROM_WORD={Good:4,Eh:3,Bad:1};
const FROM_COMMENT={'r1-01-c':4,'r1-01-d':4,'r1-02-c':4,'r1-02-d':2,'r1-03-c':3,'r1-03-d':3,'r1-04-c':2,'r1-04-d':1,'r1-05-a':3,'r1-05-b':4,'r1-05-c':1,'r1-05-d':3,'r1-06-c':1,'r1-06-d':5,'r1-07-c':1,'r1-07-d':1,'r1-08-c':1,'r1-08-d':3,'r1-09-c':2,'r1-09-d':4,'r1-10-c':2,'r1-10-d':2,'r1-11-c':1,'r1-11-d':1,'r1-12-c':2,'r1-12-d':2};
const key=JSON.parse(fs.readFileSync(new URL('../titles/runs/key.json',import.meta.url)));
const rows=fs.readFileSync(process.argv[2],'utf8').split('\n').filter(l=>l.includes('"id"')).map(l=>JSON.parse(l));
const out=rows.flatMap(({id,data:d})=>{const score=FROM_WORD[d.rating]??FROM_COMMENT[id];if(!score||!d.headline)return[];
 return [{id,claim:d.claim,title:d.headline,score,original:d.rating||null,guessed:!d.rating,comment:d.text||'',madeBy:key[id]??d.version,round:id.slice(0,2),at:d.at}]}).sort((a,b)=>a.id.localeCompare(b.id));
fs.writeFileSync(new URL('./ratings.json',import.meta.url),JSON.stringify(out,null,1)+'\n');
const n={};for(const r of out)n[r.score]=(n[r.score]??0)+1;console.log(out.length,'ratings',n,'guessed',out.filter(r=>r.guessed).length);
