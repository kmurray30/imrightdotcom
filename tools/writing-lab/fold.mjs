// Folds the "That is not X. That is Y." habit into "That is Y.", keeping the article's last one (it's usually the punchline).
const RE=/(^|[.!?]["'”’]?\s+)([A-Z][^.!?;\[\]]{0,60}?) (is|are|was|were) not ([^.!?;,\[\]]{2,80})[.;,] ([Ii]t|[Tt]hat|[Tt]his|[Tt]hey) (?:is|are|was|were) /g;
export function foldText(t,state){ return t.replace(RE,(m,lead,subj,verb,x,pron)=>{ if(state.left-- <= 1) return m; state.folded++; return `${lead}${subj} ${verb} `; }); }
export function count(t){ return [...t.matchAll(RE)].length; }
export function foldArticle(a){ const parts=[a.intro,...a.sections.flatMap(s=>s.paragraphs.map(p=>p.text)),a.conclusion]; const state={left:parts.reduce((n,p)=>n+count(p??''),0),folded:0}; const f=t=>foldText(t??'',state);
 const out={...a,intro:f(a.intro),sections:a.sections.map(s=>({...s,paragraphs:s.paragraphs.map(p=>({...p,text:f(p.text)}))})),conclusion:f(a.conclusion)}; out.folded=state.folded; return out; }
