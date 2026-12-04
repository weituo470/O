import {opendirSync} from 'node:fs';
import type {Dirent} from 'node:fs';
import {basename,extname,join,parse,resolve} from 'node:path';
import {setImmediate as yieldIO} from 'node:timers/promises';
import {DatabaseSync} from 'node:sqlite';
import {faultCode,type SourceConfig} from './sources/contracts.mjs';
import {antigravityIndex,conversationId} from './sources/desktop-chats.mjs';
import {localIO,ScopedDisk} from './sources/disk.mjs';

type Session={nativeId:string;profile:string;title:string;at:string};
type Match=(label:string)=>{score:number;term:string;partial:boolean}|null;
type Hit=Session&{nameHits:string[];previewTerm?:string;score:number};
type Result={matches:Hit[];previews:number;names:number;partial:boolean};
const empty=():Result=>({matches:[],previews:0,names:0,partial:true});
const limits={sessions:512,depth:4,dirEntries:768,sessionEntries:2000,totalEntries:24_000,preview:24_576,previewTotal:2_000_000,ms:7000};
const collections=/^(?:artifacts?|generated(?:[_ -](?:files|images|assets))?|outputs?|exports?|scratch|deliver(?:ables|ies)|images?|assets?|designs?|renders?|产物|交付物|输出|导出|图片|设计稿)$/iu;
const skipDir=/(?:^|[. _-])(?:caches?|tmp|build|dist|node_modules|vendor|dependencies|workspaces?|projects?|sessions?|tasks?|chat|chats|logs?|messages?|transcripts?|conversations?|checkpoints?|debug|history|traces?|recordings?|raw|private|secrets?|credentials?|passwords?|cookies?|auth|keys?|tokens?|metadata|system_generated)(?:$|[. _-])|(?:对话记录|会话记录|聊天记录|凭据|密码)/iu;
const skipFile=/(?:^|[. _-])(?:chats?|messages?|transcripts?|conversations?|logs?|history|traces?|credentials?|passwords?|cookies?|api[ _-]?keys?|access[ _-]?tokens?|private[ _-]?keys?|secrets?|metadata|system_generated)(?:$|[. _-])|(?:对话记录|会话记录|聊天记录|凭据|密码)/iu;
const outputs=new Set('.html .htm .pdf .png .jpg .jpeg .tif .tiff .webp .svg .gif .avif .psd .ai .fig .eps .md .txt .doc .docx .rtf .odt .ppt .pptx .odp .xls .xlsx .csv .ods .mp4 .mov .webm .mp3 .wav .epub .glb .gltf .ico .vcf'.split(' '));
const safe=(s:string)=>s.length>0&&s.length<=220&&!s.startsWith('.')&&!/[\\/:\p{C}]/u.test(s);
type Evidence={label:string;score:number;kind:string;tier:number};
function kind(n:string){
  const stem=basename(n,extname(n)).normalize('NFKC').replace(/([a-z])([A-Z])/gu,'$1 $2');
  const front=/(?:^|[^a-z])(?:front|recto)(?![a-z])|正面/iu.test(stem);
  const back=/(?:^|[^a-z])(?:back|verso)(?![a-z])|背面|反面/iu.test(stem);
  if(front!==back)return front?'front':'back';
  if(/\.html?$/iu.test(n))return 'web';
  return extname(n).toLowerCase();
}
function selectNames(found:Evidence[]){
  const sorted=found.sort((a,b)=>b.score-a.score||a.label.length-b.label.length||a.label.localeCompare(b.label));
  // A real front/back pair in the same deliverable directory tells more than a
  // third manifest/readme. Never borrow a face from another folder or let
  // scratch examples push actual top-level evidence out of the three slots.
  const tier=sorted.reduce((best,f)=>Math.max(best,f.tier),-1);
  const top=sorted.filter(f=>f.tier===tier);
  const parent=(f:Evidence)=>f.label.slice(0,f.label.lastIndexOf('/')+1);
  const groups=new Map<string,{front?:Evidence;back?:Evidence}>();
  for(const f of top){if(f.kind!=='front'&&f.kind!=='back')continue;
    const p=parent(f),pair=groups.get(p)??{};pair[f.kind]??=f;groups.set(p,pair);
  }
  const pair=[...groups.entries()].filter((entry):entry is [string,{front:Evidence;back:Evidence}]=>!!entry[1].front&&!!entry[1].back)
    .sort((a,b)=>b[1].front.score+b[1].back.score-a[1].front.score-a[1].back.score||a[0].localeCompare(b[0]))[0];
  if(pair){
    const [dir,{front,back}]=pair,rest=sorted.filter(f=>f!==front&&f!==back);
    const extra=rest.find(f=>f.tier===tier&&parent(f)===dir&&f.kind==='web')??
      rest.find(f=>f.tier===tier&&f.kind==='web')??rest[0];
    return [...(extra?[extra]:[]),front,back].map(f=>f.label);
  }
  const picked:Evidence[]=[],used=new Set<string>();
  for(const f of sorted){if(used.has(f.kind))continue;picked.push(f);used.add(f.kind);if(picked.length===3)break;}
  for(const f of sorted){if(picked.length===3)break;if(!picked.includes(f))picked.push(f);}
  return picked.map(x=>x.label);
}

/** The caller supplies currently visible, non-forgotten sessions, and a live permission guard.
 * We only release matched terms and relative deliverable names; no preview text, file bytes,
 * arbitrary project directories, title-derived paths, model calls or external URLs. */
export async function scanAntigravityTopicMetadata(source:SourceConfig,sessions:readonly Session[],match:Match,isAllowed:()=>boolean):Promise<Result>{
  const result:Result={matches:[],previews:0,names:0,partial:false};
  if(source.provider!=='antigravity'||!isAllowed()||/^(?:\\\\|\/\/)/u.test(source.root)||resolve(source.root)===parse(resolve(source.root)).root)return empty();
  const deadline=performance.now()+limits.ms,seen=new Set<string>();let count=0,previewRemaining=limits.previewTotal,db:DatabaseSync|undefined;
  try{
    // ScopedDisk normally reads a whole directory. Bound enumeration at the IO boundary.
    const disk=new ScopedDisk(source.root,{...localIO,list(path){
      const entries:Dirent[]=[],handle=opendirSync(path);
      try{let e;while((e=handle.readSync())!==null){if(entries.length===limits.dirEntries){result.partial=true;break;}entries.push(e);}return entries;}
      finally{handle.closeSync();}
    }});
    const dbPath=join(disk.root,antigravityIndex);
    function side(suffix:string){try{return disk.checkFile(dbPath+suffix).fingerprint;}catch(e){if(faultCode(e)==='not_found')return '';throw e;}}
    function identity(){return [disk.checkFile(dbPath).fingerprint,side('-wal'),side('-journal')].join('|');}
    const identityBefore=identity();side('-shm');
    db=new DatabaseSync(dbPath,{readOnly:true,allowExtension:false,timeout:350});
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON');
    const table=db.prepare("SELECT sql FROM sqlite_schema WHERE type='table' AND name='conversation_summaries'").get()?.sql;
    if(typeof table!=='string'||!/^CREATE\s+TABLE\b/iu.test(table))return empty();
    const physical=new Set(db.prepare('PRAGMA table_xinfo(conversation_summaries)').all().filter(r=>r.hidden===0).map(r=>r.name));
    if(!['conversation_id','title','killed','nesting_depth'].every(k=>physical.has(k)))return empty();
    const preview=physical.has('preview');if(!preview)result.partial=true;
    const live=db.prepare(`SELECT substr(title,1,513) title ${preview?",CASE WHEN typeof(preview)='text' THEN substr(preview,1,?) END sample":''}
      FROM conversation_summaries WHERE conversation_id=? AND nesting_depth=0 AND COALESCE(killed,0)=0 LIMIT 2`);
    for(const s of sessions){
      if(!isAllowed())return empty();
      const id=conversationId(s.nativeId);if(!id||s.profile!==source.profile||seen.has(id))continue;
      if(seen.size>=limits.sessions||count>=limits.totalEntries||performance.now()>=deadline){result.partial=true;break;}
      seen.add(id);
      // Never enumerate even the filenames of an obsolete, nested, killed or renamed session.
      const readLen=Math.max(0,Math.min(limits.preview,previewRemaining));
      const rows=preview?live.all(readLen+1,id):live.all(id);
      if(rows.length!==1){result.partial=true;continue;}
      const currentTitle=rows[0].title;
      if((currentTitle!==null&&typeof currentTitle!=='string')||s.title!==(typeof currentTitle==='string'?currentTitle.trim():'')){result.partial=true;continue;}
      let term:string|undefined,previewScore=0,sample=rows[0].sample;
      if(typeof sample==='string'&&sample){
        if(sample.length>readLen){result.partial=true;sample=sample.slice(0,readLen);}
        const text=String(sample);previewRemaining-=text.length;
        if(text.length){result.previews++;const hit=match(text);
          if(hit&&hit.term.length<=160&&!/[\p{C}]/u.test(hit.term)){term=hit.term;previewScore=44+Math.min(12,Math.floor(hit.score/10));}}
      }
      const files:Evidence[]=[];let perSession=0;
      const root=join(disk.root,'brain',id);
      const queue:{dir:string;parts:string[]}[]=[{dir:root,parts:[]}];
      for(let i=0;i<queue.length;i++){
        // Yield the desktop loop; consent/forget/source removal can interrupt a scan.
        if(i===0||i%4===0){await yieldIO();if(!isAllowed())return empty();}
        if(count>=limits.totalEntries||perSession>=limits.sessionEntries||performance.now()>=deadline){result.partial=true;break;}
        const {dir,parts}=queue[i];let entries:Dirent[];
        try{entries=disk.list(dir);}catch(e){if(faultCode(e)!=='not_found')result.partial=true;continue;}
        for(const en of entries){
          if(++count>limits.totalEntries||++perSession>limits.sessionEntries||performance.now()>=deadline){result.partial=true;break;}
          if(!safe(en.name)||en.isSymbolicLink())continue;
          const child=join(dir,en.name);
          if(en.isDirectory()){
            if(!skipDir.test(en.name)&&(parts.length>0||collections.test(en.name))){
              if(parts.length<limits.depth)queue.push({dir:child,parts:[...parts,en.name]});else result.partial=true;
            }continue;
          }
          if(!en.isFile()||!outputs.has(extname(en.name).toLowerCase())||skipFile.test(en.name))continue;
          result.names++;const hit=match(basename(en.name,extname(en.name)));if(!hit)continue;
          try{disk.checkFile(child);}catch{result.partial=true;continue;}
          const label=[...parts,en.name].join('/'),draft=parts.some(p=>/^(?:scratch|tests?|demos?|examples?|fixtures?)$|(?:^|[_ -])tests?(?:$|[_ -])/iu.test(p));
          const score=(draft?59:parts.length?86:98)+Math.min(12,Math.floor(hit.score/10))+
            (/\.html?$/i.test(en.name)?3:0)+(/(?:final|定稿)/iu.test(en.name)?1:0);
          files.push({label,score,kind:kind(en.name),tier:draft?0:parts.length?1:2});
        }
      }
      if(files.length||term){
        const strongest=files.reduce((mx,f)=>Math.max(mx,f.score),previewScore);
        const score=strongest+(files.length&&term?4:0)+Math.min(4,Math.max(0,new Set(files.map(f=>f.kind)).size-1));
        result.matches.push({...s,nativeId:id,nameHits:selectNames(files),...(term?{previewTerm:term}:{}),score});
      }
    }
    if(!isAllowed()||identity()!==identityBefore)return empty();
    side('-shm');
    result.matches.sort((a,b)=>b.score-a.score||b.at.localeCompare(a.at)||a.nativeId.localeCompare(b.nativeId));
    return result;
  }catch{return empty();}finally{db?.close();}
}
