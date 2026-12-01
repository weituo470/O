import type {FlowSnapshot} from '../shared/desktop.js';
import type {Portfolio} from './steward-portfolio.mjs';

const normalize=(s:string)=>s.normalize('NFKC').trim().toLowerCase().replace(/\s+/gu,' ');
// One insertion, deletion or substitution. Similar spelling is a suggestion, NEVER an identity.
export function nearProjectSpelling(a:string,b:string){
  const x=Array.from(a),y=Array.from(b);
  if(Math.min(x.length,y.length)<3||Math.abs(x.length-y.length)>1)return false;
  if(x.length>y.length)return nearProjectSpelling(b,a);
  let i=0,j=0,k=0;
  while(i<x.length&&j<y.length){
    if(x[i]===y[j]){i++;j++;continue;}
    if(++k>1)return false;
    if(x.length===y.length)i++;
    j++;
  }
  return k+(y.length-j)+(x.length-i)<=1;
}

/** Use the same authorised project map the Steward just showed. Never join by
 * folder basename or promote a registry entry, a similar name, or a branch
 * into a session/owner. No new I/O or permissions originate here. */
export function lookupScope(term:string,snapshot:FlowSnapshot,map:Portfolio){
  const n=normalize(term), exact=map.projects.filter(p=>normalize(p.name)===n);
  const aliases=new Map(map.projects.filter(p=>{
    const k=normalize(p.name);
    return p.kind==='registered'&&p.sessions>0&&(k===n||k.startsWith(n)&&/^\s*[|/:·—–]/u.test(k.slice(n.length))||nearProjectSpelling(n,k));
  }).map(p=>[p.id,p.name]));
  const scoped=aliases.size?{...snapshot,lanes:snapshot.lanes.map(l=>({...l,projects:l.projects.map(p=>{
    const name=aliases.get(p.canonicalId??p.id);
    return name&&p.name!==name?{...p,name}:p;
  })}))}:snapshot;
  const alternatives=[...new Set(map.projects.map(p=>p.name))].filter(name=>{
    const k=normalize(name);return k!==n&&(n.length>=2&&k.includes(n)||nearProjectSpelling(n,k));
  }).sort((a,b)=>a.length-b.length||a.localeCompare(b,'zh-CN')).slice(0,3);
  // Portfolio facts have already passed its confirmed/authorised filter.
  // A project-level statement is useful, but is not evidence of a handoff.
  const confirmedNote=exact.length===1?exact[0].facts?.find(f=>f.facet==='progress'&&f.text.trim())?.text:undefined;
  // Last-task / status fields are useful dated-or-undated leads, NOT proof
  // of ownership or completion. Never attach a shared directory's STATUS
  // to one project, or use generic README/role text as a progress report.
  const hints=exact.length===1&&exact[0].kind==='registered'?exact[0].localEvidence??[]:[];
  const seen=new Set<string>();
  const sourceNotes=['STATUS.md','项目登记 · 上次任务','项目登记 · 登记状态'].flatMap(source=>{
    const text=hints.find(h=>h.source===source)?.text.trim();
    if(!text||seen.has(text))return [];seen.add(text);return [{source,text}];
  }).slice(0,2);
  return {snapshot:scoped,registered:exact.some(p=>p.kind==='registered'),alternatives,confirmedNote,sourceNotes};
}
