import {PROVIDER_NAMES} from '../shared/desktop.js';
import {createHash} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import {StewardMemory} from './steward-memory.mjs';
import type {MemoryDiscovery} from './steward-discovery.mjs';
import type {Portfolio,PortfolioProject} from './steward-portfolio.mjs';
import {portraitChoices,type InquiryChoice} from './steward-choices.mjs';

// No network or model dependency. Do not use chat titles as declarations of intent.
export type Inquiry = {id:number; project:string; facet:string; question:string; reason:string; askedAt:number;mode?:'portrait';choices?:InquiryChoice[]};
type Status='open'|'answered'|'skipped'|'never'|'resolved'|'not-project'|'deferred';
export type InquiryRecord = Inquiry & {status:Status;closedAt:number|null;memoryId:number|null};
type Candidate=Omit<Inquiry,'id'|'askedAt'> & {key:string;score:number;verify?:string;pendingId?:number};
type HistoryRow=InquiryRecord & {gapKey:string;inPortrait?:number};
const portraitFacets=['goal','background','preference'] as const;
type PortraitFacet=typeof portraitFacets[number];
type PortraitRow={status:'active'|'paused'|'never'|'done';answered:number;resumeAt:number};
const plainFacet=(s:string)=>s.replace(/^verify:/u,'');
type AnswerResult={notice:string;memoryId?:number};
const day=24*3600*1000, norm=(x:string)=>x.normalize('NFKC').trim().toLowerCase();
const key=(name:string,facet:string)=>createHash('sha256').update(JSON.stringify([norm(name),facet])).digest('hex');
const gapKey=(project:string,facet:string)=>key(project,facet);
const toolLabels:Record<string,string>=PROVIDER_NAMES;
const sensitive=/-----BEGIN [A-Z ]*PRIVATE KEY|\b(?:sk-|ghp_|github_pat_|AKIA)[A-Za-z\d_-]{10,}|(?:密码|验证码|口令|api[_ -]?key|access[_ -]?token|password)\s*(?:是|为|等于|[:=：])\s*\S/iu;
const refuse=/^(?:我)?(?:先不(?:答|说|聊)|跳过|稍后|下次再说|以后再说|回头再说|(?:暂时|目前|还)?不(?:知道|确定|清楚)|没想好|还没想好|记不清(?:了)?|还没决定|想想再说)[。！!]?$/u;
const simpleYes=/^(?:(?:是的?|对的?|没错)[，,]\s*)?(?:是|是的|对|对的|没错|是这样|是现状|没变|没有变(?:化)?|还是这样|属实|正确|仍然如此|(?:现在)?(?:仍然|仍|依然|还是|还)?(?:有效|准确)|可以确认|确认|就是这样|yes)[。！!]?$/iu;
const simpleNo=/^(?:否|不|不是|不是的|不是了|不是这样|不太对|不对了?|不完全是|不准确|不算|有变(?:化)?|不再是|不(?:再)?(?:有效|适用|准确)|错了|(?:已经?|早已)?(?:过时|过期|失效)了?|不是我说的|目标变了|no)[。！!]?$/iu;
const facetLabels:Record<string,string>={motivation:'动机',goal:'目标',shortGoal:'近期目标',longGoal:'长期目标',preference:'协作偏好',background:'工作背景'};
// Personal prompts are visible without a click. Never surface an intimate or identifying
// statement unsolicited. The notebook remains available for manual private review.
const privatePortrait=/实名|姓名|(?:名字|电话|住址|微信号|身份证|邮箱|病史|诊断|性取向|宗教|信仰|病历|家庭住址|家庭情况)|(?:^|[，。；\s])我叫|[\w.+-]+@[\w.-]+\.|(?:\d[ -]?){8,}/iu;
function viableName(s:string){return s.length>0&&s.length<=120&&!/[\p{Cc}\p{Cf}<>\\/]/u.test(s)&&!sensitive.test(s);}
const noisy=/^(?:\..*|node_modules|build|dist|out|appdata|desktop|documents|downloads|tmp|temp|untitled|code|projects?|new project|workspace|users|home|qa|test(?:s)?|chatgpt|codex|cache|chat|sessions?|agents?|测试|临时|新建文件夹)(?:[._ -]?\d+)?$|^[a-f\d-]{24,}$|^(?:qa|temp|test)[-_][a-f\d-]{6,}$/iu;
function admissibleClue(p:PortfolioProject){
  return !noisy.test(p.name)&&(p.providers.length>=2 && p.sessions>=3 || p.sessions>=8);
}
function toPublic(r:HistoryRow,c:Candidate,map:Portfolio):Inquiry{return {id:r.id,project:r.project,facet:r.facet,question:c.question,reason:c.reason,askedAt:r.askedAt,...(r.inPortrait?{mode:'portrait' as const,choices:portraitChoices(c.facet,map)}:{})};}
// Don't copy unconfirmed user quotes into a second permanent history table. Redaction
// also ensures dismissing/forgetting the memory cannot leave a readable orphan copy.
const persistedQuestion=(c:Candidate)=>c.pendingId?'核对'+(c.project?'「'+c.project+'」的':'个人')+facetLabels[c.facet.slice(7)]+'线索 #'+c.pendingId:c.question;

export class StewardInquiry {
  private memory:StewardMemory;
  constructor(private db:DatabaseSync,private now:()=>number=Date.now){
    this.memory=new StewardMemory(db);
    db.exec(`CREATE TABLE IF NOT EXISTS steward_inquiry (
      id INTEGER PRIMARY KEY, gapKey TEXT NOT NULL,project TEXT NOT NULL,facet TEXT NOT NULL,
      question TEXT NOT NULL,reason TEXT NOT NULL,askedAt INTEGER NOT NULL,status TEXT NOT NULL,
      closedAt INTEGER,memoryId INTEGER) STRICT;
      CREATE UNIQUE INDEX IF NOT EXISTS steward_inquiry_single_open ON steward_inquiry(status) WHERE status='open';
      CREATE INDEX IF NOT EXISTS steward_inquiry_gap ON steward_inquiry(gapKey,status,closedAt);
      CREATE TABLE IF NOT EXISTS steward_portrait_task(id INTEGER PRIMARY KEY CHECK(id=1),
        status TEXT NOT NULL CHECK(status IN ('active','paused','never','done')),
        answered INTEGER NOT NULL CHECK(answered BETWEEN 0 AND 3),resumeAt INTEGER NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS steward_portrait_step(inquiry INTEGER PRIMARY KEY) STRICT;`);
  }
  history(limit=20):InquiryRecord[]{
    const n=Number.isSafeInteger(limit)?Math.min(100,Math.max(0,limit)):20;
    return this.db.prepare('SELECT id,project,facet,question,reason,askedAt,status,closedAt,memoryId FROM steward_inquiry ORDER BY id DESC LIMIT ?').all(n) as unknown as InquiryRecord[];
  }
  private open(){return this.db.prepare("SELECT *,EXISTS(SELECT 1 FROM steward_portrait_step s WHERE s.inquiry=i.id) inPortrait FROM steward_inquiry i WHERE status='open'").get() as HistoryRow|undefined;}
  private task(){return this.db.prepare('SELECT status,answered,resumeAt FROM steward_portrait_task WHERE id=1').get() as PortraitRow|undefined;}
  portraitState(){const r=this.task();return {active:r?.status==='active',answered:r?.answered??0,limit:3};}
  private pool(map:Portfolio){
    const memory=this.db.prepare("SELECT kind,project,facet,status FROM steward_memory WHERE status IN ('pending','confirmed') GROUP BY kind,project,facet,status").all() as unknown as {kind:string;project:string;facet:string;status:string}[];
    const facets=new Map<string,{known:Set<string>;pending:Set<string>}>();
    for(const r of memory){
      const k=r.kind==='person'?'':norm(r.project);
      const e=facets.get(k)??{known:new Set<string>(),pending:new Set<string>()};
      (r.status==='confirmed'?e.known:e.pending).add(r.facet);facets.set(k,e);
    }
    const names=new Map<string,number>();
    for(const p of map.projects)names.set(norm(p.name),(names.get(norm(p.name))??0)+1);
    const list:Candidate[]=[];
    function propose(project:string,facet:string,score:number,question:string,reason:string,verify?:string){
      list.push({project,facet,score,key:gapKey(project,facet),question,reason,...(verify?{verify}:{})});
    }
    const projects=new Map(map.projects.map(p=>[norm(p.name),p]));
    // Let concrete project verifications lead, but don't bury the user's own focus
    // forever beneath a large portfolio. Normal card/cooldown/suppression still apply.
    const recent=this.db.prepare("SELECT project,status FROM steward_inquiry WHERE status IN ('answered','skipped','never','not-project') ORDER BY id DESC LIMIT 2").all();
    const personalTurn=recent.length===2&&recent.every(r=>r.project!==''&&r.status==='answered');
    // At most one copy per project/facet is brought to the user's attention. A
    // pending claim can introduce a project by name before it has a workspace.
    const checks=this.db.prepare(`SELECT id,kind,project,facet,text,evidence,source FROM steward_memory WHERE id IN (
      SELECT MAX(id) FROM steward_memory WHERE status='pending'
      AND ((kind='project' AND facet IN ('motivation','goal','shortGoal','longGoal')) OR
        (kind='person' AND project='' AND facet IN ('preference','goal','background'))) GROUP BY kind,project,facet)`).all() as unknown as {
      id:number;kind:string;project:string;facet:string;text:string;evidence:string;source:string}[];
    const compact=(v:string)=>norm(v).replace(/[\p{P}\p{Z}\s]/gu,'');
    for(const r of checks){
      const n=norm(r.project),p=projects.get(n),f=facets.get(n);
      const personal=r.kind==='person';
      if((personal?privatePortrait.test(r.text+' '+r.evidence):(!viableName(r.project)||(names.get(n)??0)>1))||!r.text.trim()||r.text.length>320||
        sensitive.test([r.text,r.evidence,r.source].join(' '))||/[\p{Cf}]/u.test(r.text+r.evidence+r.source))continue;
      // Already answered or already in the user's dossier, not a new gap.
      if(f?.known.has(r.facet)||p?.facts.some(x=>x.facet===r.facet||compact(x.text)===compact(r.text))||
        (p?.intent&&compact(p.intent).includes(compact(r.text))))continue;
      const facet='verify:'+r.facet, label=facetLabels[r.facet], original=r.evidence.trim().replace(/\s+/gu,' ');
      const quote=original.length>160?original.slice(0,159)+'…':original;
      const reason='待核对线索，来自'+r.source.slice(0,130)+'。'+
        (quote&&compact(quote)!==compact(r.text)?'当时的原话：「'+quote+'」。':'')+
        '这不是已确认的事实；准确可直接确认，变化了就说现在的情况。';
      const inferred=r.source.includes('据目录推定');
      const reviewScore=personal?(personalTurn?115:92)+(r.facet==='goal'?2:r.facet==='preference'?1:0):
        95+(r.facet==='motivation'?3:r.facet==='shortGoal'?2:1)+Math.min(6,f?.known.size??0)+(p&&p.kind!=='observed'?3:0)+Math.min(4,p?.providers.length??0);
      list.push({key:gapKey(r.project,facet),score:reviewScore,
        facet,project:r.project,pendingId:Number(r.id),verify:r.text,
        question:personal?'关于你的'+label+'，有一条还没核对的线索：「'+r.text+'」。现在还准确吗？':
          inferred?'我暂时把「'+r.text+'」归在「'+r.project+'」。这确实是它的'+label+'吗？':
          '关于「'+r.project+'」，有一条还没核对的'+label+'：「'+r.text+'」。这条记录还准确吗？',reason});
    }
    for(const p of map.projects){
      const n=norm(p.name);if(!viableName(p.name)||names.get(n)!==1)continue;
      const extra=facets.get(n);
      const confirmed=new Set([...p.facts.map(f=>f.facet),...(extra?.known??[])]);
      const seen=new Set([...confirmed,...(extra?.pending??[])]);
      const kind=String(p.kind);
      const hints=(p.localEvidence??[]).filter(h=>h.text&&h.text.length<=240&&!sensitive.test(h.text)&&!/[\p{Cc}\p{Cf}]/u.test(h.text));
      const last=hints.find(h=>h.source==='项目登记 · 上次任务')??hints.find(h=>h.source==='STATUS.md');
      const readme=hints.find(h=>h.source==='README.md');
      const evidence=kind==='confirmed'?'你已为它建档':kind==='registered'?'它在本机登记的项目中':confirmed.size?'你已确认过与它相关的记录':'这里只有目录线索';
      const activity=p.sessions?'；可见 '+p.sessions+' 条会话'+(p.providers.length?'（'+p.providers.map(x=>toolLabels[x]??x).join('、')+'）':''):'';
      const basis=evidence+activity+'。';
      if(kind==='observed'&&!confirmed.size){
        if(admissibleClue(p)&&!extra?.pending.size)
          propose(p.name,'scope',25+Math.min(8,p.providers.length*2+p.sessions/20),'「'+p.name+'」需要我当作一个项目长期跟进吗？',basis+'会话多并不能证明它是你的项目，所以先问归属。');
        continue;
      }
      const score=(kind==='observed'?48:kind==='registered'?47:kind==='confirmed'?60:63)+
        Math.min(11,confirmed.size*4)+Math.min(7,extra?.pending.size??0)+Math.min(9,Math.log2(1+p.sessions)*2)+Math.min(6,p.providers.length*2);
      const why=!!p.intent.trim()||['motivation','shortGoal','longGoal','goal'].some(k=>seen.has(k));
      const progress=!!p.progress.trim()||seen.has('progress');
      if(!why)propose(p.name,'motivation',score+12,'你当初为什么想做「'+p.name+'」？',basis+
        (readme?'README.md 介绍了这个项目，但项目介绍不能代替你个人的动机。':'还缺少你明确说过的动机或目标。'));
      if(!progress){
        if(last)propose(p.name,'progress',score+6,'「'+p.name+'」的'+last.source+'记着「'+last.text+'」。这还是目前的进展吗？',
          basis+'我能找到这条本机记录，但不能确定是否仍有效。若有变化，直接告诉我现在推进到哪一步。',last.text);
        else propose(p.name,'progress',score+6,'「'+p.name+'」目前做到哪一步了？',basis+'我还没有明确的进展记录，不能把最近聊天当作完成进度。');
      }
      if(!p.intent.trim()&&!seen.has('shortGoal')&&!seen.has('goal')&&(seen.has('motivation')||seen.has('longGoal')))
        propose(p.name,'shortGoal',score+4,'「'+p.name+'」接下来最想先完成哪一件事？',basis+'有目标或动机线索，但还没有清楚的近期目标。');
      if(!p.intent.trim()&&!seen.has('longGoal')&&(seen.has('shortGoal')||seen.has('motivation'))&&progress)
        propose(p.name,'longGoal',score+2,'长一点看，你希望「'+p.name+'」最终成为什么？',basis+'已有近期目标或动机线索，还缺长期方向。');
    }
    const person=facets.get('');
    let profileAbout='';
    if(this.db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='steward_user_profile'").get())
      profileAbout=String(this.db.prepare('SELECT about FROM steward_user_profile WHERE id=1').get()?.about??'');
    if(!person?.known.has('goal')&&!person?.pending.has('goal')&&!/目标|愿景|志向|想实现|希望(?:成为|做到)|想(?:成为|做成)/u.test(profileAbout)){
      const evidenced=map.projects.filter(p=>p.kind!=='observed'||p.facts.length>0);
      const self=!!(person?.known.size||profileAbout.trim());
      const speech=!self&&!evidenced.length&&this.db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='steward_learn_job'").get()
        &&this.db.prepare('SELECT 1 FROM steward_learn_job WHERE visible=1 AND statements>0 LIMIT 1').get();
      // Knowing that work exists is evidence for asking, not an inference about identity.
      const basis=self?'你已经留下个人资料或确认过做事偏好，但我还没有你明确说过的阶段目标。':
        evidenced.length?'本机已有 '+evidenced.length+' 个建档、登记或口述的项目。知道有哪些项目，不等于知道你希望我把精力放在哪。':
        speech?'我在已接入的本机记录里识别到了你的发言，但还没有能确认的协作重心。':'';
      if(basis)propose('','goal',personalTurn?109:self?67:evidenced.length>1?66:52,
        '接下来一个月，你最希望我帮你推进哪件事？',basis);
    }
    return list.sort((a,b)=>b.score-a.score||a.key.localeCompare(b.key));
  }
  // Separate the person's collaboration context from project facts. A nickname,
  // folder, model guess or a pending statement cannot satisfy a portrait slot.
  private portraitCoverage(){
    const stored=this.db.prepare("SELECT DISTINCT facet,status FROM steward_memory WHERE kind='person' AND project='' AND status IN ('pending','confirmed')").all();
    const known=new Set(stored.filter(r=>r.status==='confirmed').map(r=>String(r.facet)));
    const pending=new Set(stored.filter(r=>r.status==='pending').map(r=>String(r.facet)));
    if(this.db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='steward_user_profile'").get()){
      const about=String(this.db.prepare('SELECT about FROM steward_user_profile WHERE id=1').get()?.about??'').trim();
      if(about)known.add('background');
      if(/目标|愿景|志向|想实现|希望(?:成为|做到)/u.test(about))known.add('goal');
      if(/偏好|我(?:更)?喜欢|我习惯|我倾向/u.test(about))known.add('preference');
    }
    return {known,pending};
  }
  private portraitCandidates(map:Portfolio):Candidate[]{
    const {known,pending}=this.portraitCoverage();
    // Declining a verification must also block a differently worded free-form
    // version of that question. Forgotten accepted answers are never re-mined.
    const blocked=this.db.prepare(`SELECT DISTINCT facet FROM steward_inquiry WHERE project='' AND
      (status IN ('answered','never') OR (status='skipped' AND closedAt>?))`).all(this.now()-14*day);
    for(const r of blocked)known.add(plainFacet(String(r.facet)));
    const checks=this.pool(map).filter(c=>!c.project&&!!c.pendingId&&!known.has(plainFacet(c.facet)));
    const questions:Record<PortraitFacet,[string,string]>={
      goal:['接下来一个月，你最希望我帮你推进哪件事？','我还没有核实你当前的工作重心，不能把最近一次聊天当作你的优先级。'],
      background:['你平时主要在做哪类工作或项目？','项目名称不能代替你自己的介绍。一句话就好，不需要姓名或单位。'],
      preference:['你希望我平时怎样跟你配合？','我还没有确认过你的协作习惯。比如，是先给建议，还是先听你把想法讲完。'],
    };
    const rest=portraitFacets.filter(f=>!known.has(f)&&!pending.has(f)).map(f=>({
      key:gapKey('',f),project:'',facet:f,score:0,question:questions[f][0],reason:questions[f][1],
    }));
    return [...checks,...rest];
  }
  startPortrait(map:Portfolio):Inquiry|null{
    this.db.exec('BEGIN IMMEDIATE');
    try{const q=this.choosePortrait(map,true,true);this.db.exec('COMMIT');return q;}
    catch(e){this.db.exec('ROLLBACK');throw e;}
  }
  pausePortrait():void{
    this.db.exec('BEGIN IMMEDIATE');
    try{
      if(this.task()?.status==='active'){
        const open=this.open();if(open?.inPortrait)this.close(open.id,'skipped',this.now());
        this.db.prepare("UPDATE steward_portrait_task SET status='paused',resumeAt=? WHERE id=1").run(this.now()+14*day);
      }
      this.db.exec('COMMIT');
    }catch(e){this.db.exec('ROLLBACK');throw e;}
  }
  private choosePortrait(map:Portfolio,allowNew:boolean,allowStart:boolean):Inquiry|null{
    const task=this.task(),now=this.now();
    if(task?.status!=='active'){
      if(!allowStart||!allowNew||task?.status==='done'||task?.status==='never'||(task?.status==='paused'&&task.resumeAt>now))return null;
      // Global idle cooldown from a recent answer is not a reason to leave a
      // live identity question unanswered. An actual recent dismissal is.
      if(this.db.prepare("SELECT 1 FROM steward_inquiry WHERE status IN ('skipped','never','not-project') AND closedAt>? LIMIT 1").get(now-day))return null;
    }
    const choices=this.portraitCandidates(map);const open=this.open();
    if(open?.inPortrait){
      const match=choices.find(c=>c.key===open.gapKey&&persistedQuestion(c)===open.question);
      if(match)return toPublic(open,match,map);
      this.close(open.id,'resolved',now);
    }
    if(!choices.length||(task?.status==='active'&&task.answered>=3)){
      if(task?.status==='active')this.restPortrait(now);
      return null;
    }
    if(!allowNew)return null;
    if(task?.status!=='active'){
      this.db.exec("INSERT INTO steward_portrait_task VALUES(1,'active',0,0) ON CONFLICT(id) DO UPDATE SET status='active',answered=0,resumeAt=0");
    }
    // Reuse a matching personal card. Otherwise defer (don't reject or answer)
    // an outstanding project card; it can be resumed with the same id later.
    if(open&&!open.inPortrait){
      const match=choices.find(c=>c.key===open.gapKey&&persistedQuestion(c)===open.question);
      if(match){
        this.db.prepare('INSERT OR IGNORE INTO steward_portrait_step VALUES(?)').run(open.id);
        return toPublic({...open,inPortrait:1},match,map);
      }
      this.close(open.id,'deferred',now);
    }
    const c=choices[0],id=this.insert(c,now);
    this.db.prepare('INSERT INTO steward_portrait_step VALUES(?)').run(id);
    return toPublic(this.open()!,c,map);
  }
  private restPortrait(now:number){
    const {known}=this.portraitCoverage();
    if((this.task()?.answered??0)>=3||portraitFacets.every(f=>known.has(f)))
      this.db.exec("UPDATE steward_portrait_task SET status='done' WHERE id=1");
    else this.db.prepare("UPDATE steward_portrait_task SET status='paused',resumeAt=? WHERE id=1").run(now+14*day);
  }
  private insert(c:Candidate,now:number){
    return this.db.prepare("INSERT INTO steward_inquiry(gapKey,project,facet,question,reason,askedAt,status) VALUES(?,?,?,?,?,?,'open')")
      .run(c.key,c.project,c.facet,persistedQuestion(c),c.pendingId?'本机待核对线索。':c.reason,now).lastInsertRowid;
  }
  next(map:Portfolio,allowNew=true):Inquiry|null{
    this.db.exec('BEGIN IMMEDIATE');
    try{
      const result=this.task()?.status==='active'?this.choosePortrait(map,allowNew,false):this.choose(map,allowNew);
      this.db.exec('COMMIT');return result;
    }catch(e){this.db.exec('ROLLBACK');throw e;}
  }
  private choose(map:Portfolio,allowNew:boolean):Inquiry|null{
    const open=this.open(), now=this.now();
    if(!allowNew&&!open)return null;
    const t=this.task(),silencePersonal=t?.status==='never'||(t?.status==='paused'&&t.resumeAt>now);
    const pool=this.pool(map).filter(c=>!silencePersonal||c.project!=='');
    if(open){
      const active=pool.find(c=>c.key===open.gapKey&&persistedQuestion(c)===open.question);
      if(active)return toPublic(open,active,map);
      this.close(open.id,'resolved',now); // new evidence or source revoked, withdraw even before the user responds
    }
    if(!allowNew)return null;
    const latest=this.db.prepare("SELECT max(max(askedAt,coalesce(closedAt,askedAt))) AS last FROM steward_inquiry").get()?.last;
    if(latest!=null&&Number(latest)>now-day)return null; // cooldown starts again on reply/dismiss, even to a days-old card
    const blocked=this.db.prepare(`SELECT gapKey FROM steward_inquiry WHERE status IN ('answered','never','not-project')
      OR (status='skipped' AND closedAt>?)`).all(now-day*14);
    const blockedKeys=new Set(blocked.map(r=>String(r.gapKey)));
    const recentScope=!!this.db.prepare("SELECT 1 FROM steward_inquiry WHERE facet='scope' AND askedAt>? LIMIT 1").get(now-day*7);
    const available=pool.filter(c=>!blockedKeys.has(c.key)&&(c.facet!=='scope'||!recentScope));
    for(const row of this.db.prepare("SELECT * FROM steward_inquiry WHERE status='deferred' ORDER BY id DESC").all() as unknown as HistoryRow[]){
      const c=available.find(c=>c.key===row.gapKey&&persistedQuestion(c)===row.question);
      if(!c){this.db.prepare("UPDATE steward_inquiry SET status='resolved',closedAt=? WHERE id=? AND status='deferred'").run(now,row.id);continue;}
      this.db.prepare("UPDATE steward_inquiry SET status='open',closedAt=NULL WHERE id=?").run(row.id);
      return toPublic(row,c,map);
    }
    const picked=available[0];
    if(!picked)return null;
    this.insert(picked,now);
    return toPublic(this.open()!,picked,map);
  }
  private close(id:number,status:Status,now:number,memoryId:number|null=null){
    this.db.prepare("UPDATE steward_inquiry SET status=?,closedAt=?,memoryId=? WHERE id=? AND status='open'").run(status,now,memoryId,id);
  }
  respond(id:number,action:'answer'|'skip'|'never',text:string|undefined,map:Portfolio):AnswerResult{
    if(!Number.isSafeInteger(id)||!['answer','skip','never'].includes(action))throw Error('补问操作无效。');
    this.db.exec('BEGIN IMMEDIATE');
    try{
      const r=this.open(),now=this.now();
      if(!r||r.id!==id)throw Error('这条问题已不是当前补问。');
      let result:AnswerResult;
      const current=(r.inPortrait?this.portraitCandidates(map):this.pool(map)).find(c=>c.key===r.gapKey&&persistedQuestion(c)===r.question);
      if(r.inPortrait&&action==='answer'&&typeof text==='string'){
        const v=text.trim().replace(/[。！!]+$/u,'');
        if(/^(?:请)?(?:不要|别|不用)(?:再|继续)(?:问(?:我)?(?:这个|这个问题)?|追问|做这个任务)(?:了)?$|^(?:停止|结束)(?:这(?:个|轮))?(?:任务|补问|了解任务)$/u.test(v))action='never';
        else if(/^(?:我)?(?:暂时|现在|今天|先)?(?:不想说|不想回答|不聊(?:这个)?|不方便说|暂停(?:一下)?|过会儿再说|以后再说|下次再说|稍后再说)(?:了|吧)?$/u.test(v))action='skip';
      }
      if(action!=='answer'||(typeof text==='string'&&refuse.test(text.trim()))){
        this.close(id,action==='never'?'never':'skipped',now);
        result={notice:action==='never'?'以后不再问这条问题。':'已跳过；近期不会重复这一问。'};
      }else if(!current){
        this.close(id,'resolved',now);result={notice:'依据已经变化，这条问题已收回；未保存回答。'};
      }else {
        const s=typeof text==='string'?text.trim():'';
        if(!s||s.length>480||/[\p{Cc}\p{Cf}]/u.test(s.replace(/[\n\r\t]/g,''))||sensitive.test(s))
          throw Error('请用 1–480 字回答，不要填写密码或密钥。');
        if(r.inPortrait&&/[?？]$/u.test(s))throw Error('这看起来是一个问题，不会保存成你的个人资料。可以直接回答，或稍后再聊。');
        const no=r.facet==='scope'&&/^(?:否|不(?:是|用|要|需要|算|必)?|不是我的)(?:$|[，。,、！!\s]|长期跟进|项目|我的|跟进|记住)/u.test(s);
        if(no){this.close(id,'not-project',now);result={notice:'已不再就这个目录追问。没有把它记为你的项目。'};}
        else if(current.pendingId){
          if(simpleNo.test(s)||/^(?:不用了|不(?:想|要)确认|拒绝(?:确认)?|暂不确认|不是这个项目的|不是这个项目|归属错了)[。！!]?$/u.test(s)){
            this.close(id,'never',now);result={notice:'未确认这条线索，也不会再就它追问；仍可在「记忆」中修正或忽略。'};
          }else{
            const accepted=simpleYes.test(s);
            if(!accepted&&(/[？?]$/u.test(s)||/^(?:不是|其实是|应该是|属于).{0,20}(?:另一个项目|别的项目|项目的目标|的项目)/u.test(s)))
              throw Error('如果归属有误，请在「记忆」里改正项目；此处只更新这条线索的内容。');
            const value=accepted?current.verify!:s.replace(/^(?:不是(?:的)?|不对|不准确|目标变了|过时了)[，,：:]\s*(?=\S)/u,'').trim();
            const memoryId=current.pendingId;
            this.memory.review(memoryId,'accept',value);
            if(!accepted){
              // Keep the original quotation unchanged; make the correction's
              // author explicit instead of pretending it was the source's words.
              this.db.prepare("UPDATE steward_memory SET source=substr(source,1,145)||? WHERE id=?")
                .run(' · 你在补问 #'+id+' 更正（依据为原句）',memoryId);
            }
            this.close(id,'answered',now,memoryId);
            result={notice:accepted?'已确认原来的那条记忆，没有新增副本。':'已按你的回答修正并确认原来的记忆；原始依据仍可查看。',memoryId};
          }
        }else{
          let value=s;
          if(r.facet==='scope'){
            if(!/^(?:是(?:的)?|需要|要跟进|算是|对(?:的)?|要|可以|请跟进)(?:$|[，。,！!\s]|我的|一个|长期|跟进|把|这个)/u.test(s))throw Error('只看到目录线索，不能替你猜：可答「是，需要跟进」或「不用」。');
            value='这是我希望总管跟进的项目。'+(s.length>6?s:'');
          } else if(simpleYes.test(s)||simpleNo.test(s)){
            if(current.verify&&simpleYes.test(s))value=current.verify;
            else throw Error('请补充一句具体情况；单独的「是／不是」不能作为动机、目标或新进展。也可以稍后再答。');
          }
          const facet=(r.facet==='scope'?'background':r.facet) as MemoryDiscovery['facet'];
          const c:MemoryDiscovery={kind:r.project?'project':'person',project:r.project,facet,value,evidence:r.question+'\n你的回答：'+s};
          if(value.length>480)throw Error('回答过长，请简短一些。');
          this.memory.add(c,'你对总管补问 #'+id+' 的回答');
          const row=this.db.prepare("SELECT id FROM steward_memory WHERE kind=? AND project=? AND facet=? AND text=? AND status IN ('confirmed','pending') ORDER BY id LIMIT 1").get(c.kind,c.project,c.facet,c.value);
          if(!row)throw Error('回答未保存：请检查是否含敏感信息，或是否曾明确忽略同一条记忆。');
          const memoryId=Number(row.id);
          this.memory.review(memoryId,'accept',c.value);this.close(id,'answered',now,memoryId);
          result={notice:'你的回答已记住，可在「记忆」里修正或移除。',memoryId};
        }
      }
      if(r.inPortrait){
        const state=this.db.prepare('SELECT status FROM steward_inquiry WHERE id=?').get(r.id)?.status;
        if(state==='answered'){
          this.db.exec("UPDATE steward_portrait_task SET answered=answered+1 WHERE id=1 AND status='active' AND answered<3");
          if((this.task()?.answered??3)>=3||!this.portraitCandidates(map).length)this.restPortrait(now);
        }else if(state==='skipped'){
          this.db.prepare("UPDATE steward_portrait_task SET status='paused',resumeAt=? WHERE id=1").run(now+14*day);
          result.notice='已暂停这轮了解任务，近期不会再问。';
        }else if(state==='never'){
          if(action==='never'){
            this.db.exec("UPDATE steward_portrait_task SET status='never',resumeAt=0 WHERE id=1");
            result.notice='已停止个人了解任务，不会再自动开始；项目补问不受影响。';
          }else{ // Negative evidence is not an instruction to permanently disable the feature.
            this.db.prepare("UPDATE steward_portrait_task SET status='paused',resumeAt=? WHERE id=1").run(now+14*day);
          }
        }
      }
      this.db.exec('COMMIT');return result;
    }catch(e){this.db.exec('ROLLBACK');throw e;}
  }
}
