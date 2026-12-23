import fs from 'fs';
const R=new URL('../../../',import.meta.url).href;const imp=p=>import(R+p);
const { generateAngles }=await imp('pipeline/stages/conspirator/index.js');const { fetchWiki }=await imp('pipeline/stages/wiki_searcher/index.js');
const { filterWiki }=await imp('pipeline/stages/wiki_filterer/index.js');const { extract }=await imp('pipeline/stages/ref_extractor/index.js');
const F=JSON.parse(fs.readFileSync(process.argv[2]));
const want=['Cows hibernate','Hats cause cancer','cats are plotting against us','Australia is owned by Zimbabwe','breakfast is a lie','Mondays should be illegal','left handed people are smarter','my phone is listening to me','Dogs are reincarnated nice humans','trees are watching you','water is overrated','Kangaroos can’t jump'];
const out=fs.existsSync('set.json')?JSON.parse(fs.readFileSync('set.json')):[];
const work=want.filter(c=>!out.some(o=>o.claim===c)).map(claim=>({claim,id:F.find(f=>f.claimText===claim).id}));
const one=async()=>{while(work.length){const x=work.shift(),t=Date.now();try{
 x.old??=(await (await fetch('https://imright.com/api/articles/'+x.id)).json()).article.articleData;
 x.n=(x.n??0)+1;x.c??=await generateAngles(x.claim,{testimony:[]});
 const w=await fetchWiki(x.c),f=await filterWiki(x.c,w),{extracted}=await extract(x.c,f,{slug:null});
 out.push({claim:x.claim,old:x.old,angles:x.c,extracted});fs.writeFileSync('set.json',JSON.stringify(out));
 console.log('ok',x.claim,Object.values(extracted).flat().length,((Date.now()-t)/1000|0)+'s');
}catch(e){console.log('retry',x.claim,e.message.slice(0,80));if(x.n<4){work.push(x);await new Promise(r=>setTimeout(r,6000))}}}};
await one();process.exit(0);
