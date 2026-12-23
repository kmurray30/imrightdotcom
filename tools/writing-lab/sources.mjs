import fs from 'fs';
const R=new URL('../../',import.meta.url).href;
const imp=(p)=>import(R+p);
const { generateAngles }=await imp('pipeline/stages/conspirator/index.js');
const { fetchWiki }=await imp('pipeline/stages/wiki_searcher/index.js');
const { filterWiki }=await imp('pipeline/stages/wiki_filterer/index.js');
const { extract }=await imp('pipeline/stages/ref_extractor/index.js');
const pub={'free trade is bad':'96081765','Weed is not addictive':'745687d4','Chores should be illegal':'d8a503f1','cats lay eggs':'cf0fe980','the earth is hollow':'64b5dbef','Spending time with your mom will make you rich':'1753f4cf'};
const F=JSON.parse(fs.readFileSync(process.argv[2])); // the public feed, as JSON
const all=[]; // the first round also used saved test articles; they are in set.json now
const q=[...all.filter(a=>['geese are running a protection racket','socks are a conspiracy','cereal is a soup','my left sock is evil','the 90s never ended','my cat Biscuit is a criminal mastermind'].includes(a.claim)),
 ...Object.entries(pub).map(([claim,id])=>({claim,id:F.find(f=>f.id.startsWith(id)).id}))];
const out=fs.existsSync('set.json')?JSON.parse(fs.readFileSync('set.json')):[];
let work=q.filter(x=>!out.some(o=>o.claim===x.claim));
await Promise.all([0].map(async()=>{ while(work.length){ const x=work.shift(); const t=Date.now(); try{
  if(x.id) x.old=(await (await fetch('https://imright.com/api/articles/'+x.id)).json()).article.articleData;
  x.n=(x.n??0)+1; const c=x.c??=await generateAngles(x.claim,{testimony:x.testimony??[]});
  const w=await fetchWiki(c); const f=await filterWiki(c,w); const {extracted}=await extract(c,f,{slug:null});
  out.push({claim:x.claim,testimony:x.testimony,old:x.old,extracted}); fs.writeFileSync('set.json',JSON.stringify(out));
  console.log('ok',x.claim,Object.values(extracted).flat().length,((Date.now()-t)/1000|0)+'s');
 }catch(e){console.log('retry',x.claim,e.message.slice(0,60)); if(x.n<5){work.push(x); await new Promise(r=>setTimeout(r,8000))}} } }));
process.exit(0);
