import type { DatabaseSync } from 'node:sqlite';
import type { FlowStore } from './items/flow.mjs';
import { validatedRef } from './items/store.mjs';
import { sessionFingerprinter } from './items/tombstones.mjs';
import type { SessionRef } from '../shared/desktop.js';
import type { ReturnSuggestion, ReturnSuggestionSignal, ReturnSuggestionsState } from '../shared/return-suggestions.js';

const day=86_400_000, defaultLimit=3, maxLimit=10;
const limitKey='return-suggestions:limit', recentKey='return-suggestions:choices';
const identity=(r:SessionRef)=>JSON.stringify([r.provider,r.profile,r.nativeId]);
const isLimit=(n:unknown):n is number=>typeof n==='number'&&Number.isInteger(n)&&n>=1&&n<=maxLimit;
const generic=/^(?:未命名(?:会话|聊天|对话|工作区)?(?:\s*[·:：-].*)?|新(?:的)?(?:会话|聊天|对话)|new (?:session|chat|conversation|thread)|untitled(?: (?:chat|conversation|session))?|guardian review|你好|hello|hi|继续|continue|test|测试|\.{1,8}|…+)$/iu;
function usefulTitle(s:string|null){const t=s?.normalize('NFKC').trim();return !!t&&/[\p{L}\p{N}]/u.test(t)&&!generic.test(t);}
function activity(s:string|null,now:number){if(!s||!/^\d{4}-\d\d-\d\d(?:T|$)/u.test(s))return 0;const t=Date.parse(s);return t>0&&t<=now?t:0;}
const note=(s:ReturnSuggestionSignal,age:number)=>s==='pinned'?'关联了你置顶在「手边」的事项':s==='takeover'?'你指定的事项接手会话':
  s==='opened'?'你最近在 O 选择过继续这段会话':s==='linked'?'关联了你尚未关闭的事项':
  age<=1?'最近 24 小时有会话更新':age<=7?'近 7 天有会话更新':age<=15?'近 15 天有会话更新':'近 50 天有会话更新';

type Binding={name:string;id:string;closed:boolean;pinned:boolean;takeover:boolean};
type Choice=[string,number];
type Candidate={value:ReturnSuggestion;project:string;key:string;score:number;latest:number};

/** Reads projected catalog data only. The main process must pass its own FlowStore (not renderer IDs
 * or a cached renderer snapshot). Re-querying here is intentional: revocation wins over a recency hit. */
export class ReturnSuggestionsStore {
  constructor(private readonly db:DatabaseSync,private readonly flow:Pick<FlowStore,'snapshot'|'location'>,private readonly now=Date.now,private readonly fixture=false){}
  private read(k:string){return this.db.prepare('SELECT value FROM workspace_meta WHERE key=?').get(k)?.value;}
  private write(k:string,v:string){this.db.prepare('INSERT INTO workspace_meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(k,v);}
  private choices(now:number):Choice[]{
    const value=this.read(recentKey);if(typeof value!=='string'||value.length>10000)return [];
    try{
      const input:unknown=JSON.parse(value);if(!Array.isArray(input))return [];
      return input.slice(0,64).filter((r):r is Choice=>Array.isArray(r)&&r.length===2&&typeof r[0]==='string'&&/^[0-9a-f]{64}$/u.test(r[0])&&
        typeof r[1]==='number'&&Number.isSafeInteger(r[1])&&r[1]>0&&r[1]<=now&&r[1]>=now-30*day);
    }catch{return [];}
  }
  /** Only invoked for explicit continue outcomes, never for opening the home screen, a search
   * result, an inspected node, a failed launch or a synthetic preview. No raw ID/title is retained. */
  recordContinued(input:SessionRef){
    if(this.fixture)return;
    const r=validatedRef(input);if(!this.flow.location(r))return;
    const h=sessionFingerprinter(this.db)(r.provider,r.profile,r.nativeId);
    if(this.db.prepare('SELECT 1 FROM forgotten_session WHERE fingerprint=?').get(h)||
       this.db.prepare('SELECT archived FROM session_directory WHERE origin=? AND profile=? AND native_id=?').get(r.provider,r.profile,r.nativeId)?.archived!==0)return;
    const now=this.now(),next:Choice[]=[[h,now],...this.choices(now).filter(c=>c[0]!==h)];
    this.write(recentKey,JSON.stringify(next.slice(0,64)));
  }
  forget(input:SessionRef){
    let r:SessionRef;
    try{r=validatedRef(input);}catch{return;} // unrecordable identity: no trace to remove
    const h=sessionFingerprinter(this.db)(r.provider,r.profile,r.nativeId);
    const left=this.choices(this.now()).filter(c=>c[0]!==h);
    if(left.length)this.write(recentKey,JSON.stringify(left));else this.db.prepare('DELETE FROM workspace_meta WHERE key=?').run(recentKey);
  }
  execute(input:unknown):ReturnSuggestionsState{
    if(!input||typeof input!=='object'||Array.isArray(input))throw Error('无效的会话推荐操作。');
    const c=input as Record<string,unknown>;
    if(c.op==='set-limit'&&Object.keys(c).length===2&&isLimit(c.limit))this.write(limitKey,String(c.limit));
    else if(c.op!=='list'||Object.keys(c).length!==1)throw Error('推荐数量必须为 1 到 10 的整数。');
    const stored=Number(this.read(limitKey)),limit=isLimit(stored)?stored:defaultLimit;
    const index=this.flow.snapshot();let now=this.now();
    if(this.fixture){
      let latest=0;
      for(const lane of index.lanes)for(const p of lane.projects)for(const s of p.sessions)
        if(!s.archived&&!s.stale)latest=Math.max(latest,activity(s.updatedAt,Number.MAX_SAFE_INTEGER));
      if(latest)now=latest;
    }
    const bindings=new Map<string,Binding[]>(),closedItems=new Set<string>();
    for(const r of this.db.prepare('SELECT id FROM work_item WHERE closed=1').all())closedItems.add(String(r.id));
    // Match real manual relations, never inferred project labels or the shared directory of a sibling.
    for(const b of this.db.prepare(`SELECT s.origin,s.profile,s.native_id,i.id,i.name,i.closed,i.at_hand,
      t.item_id IS NOT NULL AS takeover FROM work_item_session s JOIN work_item i ON i.id=s.item_id
      LEFT JOIN work_item_takeover t USING(item_id,origin,profile,native_id)
      ORDER BY i.closed,i.at_hand DESC,takeover DESC,i.id`).all()){
      const k=JSON.stringify([b.origin,b.profile,b.native_id]),v=bindings.get(k)??[];
      v.push({id:String(b.id),name:String(b.name),closed:b.closed===1,pinned:b.at_hand===1,takeover:b.takeover===1});bindings.set(k,v);
    }
    const tombs=new Set(this.db.prepare('SELECT fingerprint FROM forgotten_session').all().map(f=>String(f.fingerprint)));
    const opens=new Map(this.choices(now)),fp=sessionFingerprinter(this.db),candidates=new Map<string,Candidate>();
    for(const lane of index.lanes)for(const project of lane.projects)for(const s of project.sessions){
      if(s.stale||s.archived)continue;
      const key=identity(s);if(candidates.has(key))continue;
      const h=(tombs.size||opens.size)?fp(s.provider,s.profile,s.nativeId):'';
      if(tombs.has(h))continue;
      const b=bindings.get(key)?.[0];
      if(b?.closed||(!b&&project.itemId&&closedItems.has(project.itemId)))continue;
      const last=activity(s.updatedAt,now),age=last?(now-last)/day:Infinity,open=opens.get(h)??0;
      const signal=b?.pinned?'pinned':b?.takeover?'takeover':open?'opened':b?'linked':'recent';
      if(signal==='recent'&&(age>50||!usefulTitle(s.title)))continue;
      const projectId=b?'item:'+b.id:(project.canonicalId??project.id),known=!projectId.startsWith('independent:');
      const projectName=b?.name||(known?project.name:null);
      const base={pinned:142,takeover:118,opened:96,linked:74,recent:40}[signal];
      const freshness=Math.max(0,1-age/50)*20;
      const score=base+freshness+(open?Math.max(0,1-(now-open)/(30*day))*18:0)+(b?.takeover&&signal==='pinned'?6:0);
      // For DSH and Codex compressed storage is not archival status. The normal continuation
      // path revalidates actual native capabilities and gives the same locator fallback as other views.
      const session={provider:s.provider,profile:s.profile,nativeId:s.nativeId,title:s.title,
        updatedAt:last?s.updatedAt:null,stale:false,archived:false,compressed:s.compressed,visibility:s.visibility};
      candidates.set(key,{value:{session,projectName,signal,reason:(this.fixture?'示例：':'')+note(signal,age)},key,project:known?projectId:key,score,latest:Math.max(open,last)});
    }
    // Greedy diversification is a soft penalty, never a quota by tool/project. Strong deliberate
    // activity can still occupy multiple slots; tied observations use identity, never random jitter.
    const suggestions:ReturnSuggestion[]=[],used=new Map<string,number>();
    while(candidates.size&&suggestions.length<limit){
      let best:Candidate|undefined,top=-Infinity;
      for(const c of candidates.values()){
        const n=c.score-30*(used.get(c.project)??0);
        if(n>top||(n===top&&best&&(c.latest>best.latest||c.latest===best.latest&&c.key<best.key))){best=c;top=n;}
      }
      if(!best)break;
      suggestions.push(best.value);candidates.delete(best.key);used.set(best.project,(used.get(best.project)??0)+1);
    }
    return {limit,suggestions};
  }
}
