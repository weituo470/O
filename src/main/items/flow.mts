import { createHash } from 'node:crypto';
import { posix, win32 } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { ContinuationResult, FlowLaneId, FlowProject, FlowSession, FlowSnapshot, SessionRef, Track } from '../../shared/desktop.js';
import type { SourceConfig } from '../sources/contracts.mjs';
import { validatedRef } from './store.mjs';
import type { TakeoverLocation } from './store.mjs';
import { makeContinuation, type LaunchPorts } from '../launch/codex.mjs';

const lanes = ['life', 'software', 'metacognition', 'unassigned'] as const;
const tracksInOrder = ['life', 'software', 'metacognition'] as const;
const bits:Record<Track,number> = {life:1,software:2,metacognition:4};
const memberships = (x: unknown):Track[] | null => {
  if(x===null)return null;
  if(x==='unassigned')return [];
  const a=Array.isArray(x)?x:[x];
  if(a.length>3||a.includes(undefined)||!a.every(t=>tracksInOrder.some(track=>track===t))||new Set(a).size!==a.length)
    throw Error('Invalid flow track');
  return [...a] as Track[];
};
const norm = (s: string) => s.normalize('NFKC').toLowerCase().trim();
const key = (r: SessionRef) => JSON.stringify([r.provider, r.profile, r.nativeId]);
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const text = (v: unknown) => typeof v === 'string' ? v : null;
type Row = Record<string, unknown>;
const ref = (r: Row): SessionRef => ({
  provider: r.origin as SessionRef['provider'], profile: String(r.profile), nativeId: String(r.native_id),
});
const stopNames = new Set(['', 'documents', 'desktop', 'downloads', 'users', 'home', 'root', 'tmp', 'temp',
  'projects', 'project', 'repos', 'code', 'dev', 'workspace', 'workspaces', 'src', 'chatgpt', 'codex',
  '软件开发', '现实世界活动', '元认知', '项目', '新项目', '未命名', 'new project', 'untitled',
  'demo', 'temp', 'sandbox', 'test', 'tests', 'app', 'application', 'work', 'repository']);

// Only path metadata supplied by the existing index: never stat or inspect a project folder.
function workspace(raw: unknown) {
  if (typeof raw !== 'string' || !raw || /[\u0000-\u001f]/u.test(raw)) return null;
  const value = raw.replace(/^\\\\\?\\(?=[a-z]:)/iu, '');
  const win = /^[a-z]:[\\/]/iu.test(value);
  if (!win && !value.startsWith('/')) return null;
  const api = win ? win32 : posix;
  const clean = api.normalize(value).replace(/[\\/]+$/u, '');
  const name = api.basename(clean);
  const parts = clean.split(/[\\/]+/u).filter(Boolean);
  // Never treat an account/home directory or a general-purpose workspace root as a project.
  if (parts.length < 2 || stopNames.has(norm(name)) || name.startsWith('.')
      || /^(?:[a-z]:[\\/](?:users|documents and settings)|\/(?:users|home))[\\/][^\\/]+$/iu.test(clean)
      || /^\/mnt\/[a-z]$/iu.test(clean)) return null;
  return { id: win ? clean.toLowerCase() : clean, name,
    codeRoot: parts.slice(0, -1).some(p => /^(?:repos|sourcecode|src|code|dev)$/iu.test(p)) };
}
const vocabulary: Record<Track, RegExp> = {
  life: /现实世界活动|黑客松报名|(?:报名|参加|筹备|出席).{0,8}(?:黑客松|线下活动|会议|大会|比赛|展会)|(?:黑客松|会议|大会|活动|比赛|展会).{0,8}(?:报名|签到|出行|日程|场地|参赛|现场)|线下活动|出差行程|旅行计划|就医预约|酒店预订|活动报名|活动筹备|参赛报名|\bhackathon registration\b|\btravel itinerary\b/iu,
  software: /软件开发|代码(?:重构|审查|实现|调试)|修复.{0,6}(?:漏洞|错误|缺陷|崩溃|bug)|(?:开发|实现|调试|测试|修复|重构|构建).{0,8}(?:接口|登录|页面|前端|后端|代码|组件|编译|模块|编辑器|客户端)|(?:搭建|实现).{0,6}原型|(?:接口|代码|前端|后端|组件|项目).{0,4}(?:开发|调试|重构|部署)|单元测试|数据库迁移|\b(?:refactor|debugging|unit tests?|code review|fix bug|software development)\b/iu,
  metacognition: /元认知|思维模型|认知偏差|认知反思|决策(?:方法|偏差|复盘)|思维(?:复盘|反思)|自我(?:观察|反思|认知)|学习方法|\b(?:metacognition|cognitive bias|self.reflection)\b/iu,
};
function semantic(value: string) {
  return (Object.keys(vocabulary) as Track[]).filter(track => vocabulary[track].test(value));
}
function add<T>(map: Map<string, Set<T>>, id: string, values: Iterable<T>) {
  let group = map.get(id);
  if (!group) { group = new Set<T>(); map.set(id, group); }
  for (const v of values) group.add(v);
}
// Nontrivial names only; Latin tokens may not match inside unrelated words (ALL vs install).
function searchableName(name: string) {
  const n = norm(name);
  if (n.length < 2 || stopNames.has(n) || /^\d+$/u.test(n) || /^[a-z0-9]{1,2}$/u.test(n)
      || /^(?:新?项目|project)[ _-]?(?:[a-z]|\d+)$/u.test(n)) return null;
  return n;
}
type TrieNode<T> = { next: Map<string,TrieNode<T>>; ends?: Set<T> };
class Names<T> {
  private root: TrieNode<T> = {next:new Map()};
  private exact = new Map<string,Set<T>>();
  add(raw: string, value: T) {
    const n = searchableName(raw);
    if (!n) return;
    add(this.exact,n,[value]);
    let node = this.root;
    for (let i=0;i<n.length;i++) {
      let next = node.next.get(n[i]);
      if (!next) { next = {next:new Map()}; node.next.set(n[i],next); }
      node = next;
    }
    (node.ends ??= new Set()).add(value);
  }
  equal(raw:string) { return this.exact.get(norm(raw)) ?? []; }
  ambiguous(raw:string) { return (this.exact.get(norm(raw))?.size ?? 0)>1; }
  in(title: string) {
    const hits = new Set<T>();
    const word = (ch: string|undefined) => !!ch && /[a-z0-9]/u.test(ch);
    for (let i=0; i<title.length; i++) {
      if (word(title[i]) && word(title[i-1])) continue;
      let node:TrieNode<T>|undefined = this.root;
      for (let j=i; j<title.length; j++) {
        node = node.next.get(title[j]);
        if (!node) break;
        if (node.ends && !(word(title[j]) && word(title[j+1]))) for (const v of node.ends) hits.add(v);
      }
    }
    return hits;
  }
}
const visible = `FROM session_directory s JOIN index_source p ON
  p.provider=s.origin AND p.configured_profile=s.configured_profile AND p.active_profile=s.profile AND p.enabled=1
  JOIN json_each(?) allowed ON s.origin=json_extract(allowed.value,'$[0]')
    AND s.configured_profile=json_extract(allowed.value,'$[1]')
  LEFT JOIN flow_track_override o USING(origin,profile,native_id)
  WHERE p.status IN ('ready','partial') AND s.last_seen=p.last_scan`;
const columns = 's.origin,s.profile,s.native_id,s.title,s.updated_at,s.cwd,s.configured_profile,s.resume_kind,s.archived,s.compressed,s.visibility,o.track AS override,o.secondary_mask';

export class FlowStore {
  constructor(private db: DatabaseSync, private sources: () => readonly SourceConfig[]) {}
  private allowed() {
    return JSON.stringify(this.sources().map(s => [s.provider, s.profile]));
  }
  location(value: unknown): TakeoverLocation | null {
    const r = validatedRef(value);
    const row = this.db.prepare(`SELECT ${columns} ${visible} AND s.origin=? AND s.profile=? AND s.native_id=?`)
      .get(this.allowed(), r.provider, r.profile, r.nativeId);
    if (!row) return null;
    return { ...r, configuredProfile: String(row.configured_profile), title: text(row.title), cwd: text(row.cwd),updatedAt:text(row.updated_at),
      stale: false, inactive: false, canResume: row.resume_kind === 'codex-thread' };
  }
  async continueSession(value: unknown, action: unknown, ports: LaunchPorts, preview: boolean): Promise<ContinuationResult> {
    if (action !== 'open' && action !== 'copy' && action !== 'copy-title' && action !== 'terminal' && action !== 'reveal') throw new Error('Invalid continuation request');
    const r = validatedRef(value), initial = this.location(r);
    const unavailable = {outcome:'unavailable',reason:'missing_source',fallback:null} as const;
    if (!initial) return unavailable;
    // Package discovery is asynchronous. Recheck authority/current location immediately before spawning.
    const stillVisible = () => {
      const current = this.location(r);
      return current && current.cwd === initial.cwd && current.configuredProfile === initial.configuredProfile
        && current.canResume === initial.canResume;
    };
    const guarded = { ...ports, openDesktop: ports.openDesktop ? (id: string) =>
      stillVisible() ? ports.openDesktop!(id) : Promise.resolve(false) : undefined,
      openTerminal: (...args: Parameters<LaunchPorts['openTerminal']>) =>
      stillVisible() ? ports.openTerminal(...args) : Promise.resolve(false) };
    const result = await makeContinuation(this.sources(), guarded, preview,()=>!!stillVisible())(initial,action);
    return stillVisible() ? result : unavailable;
  }
  setTrack(value: unknown, choice: unknown): FlowSnapshot {
    const r = validatedRef(value);
    const selected=memberships(choice);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (!this.location(r)) throw new Error('Session is no longer visible');
      if (selected === null) this.db.prepare('DELETE FROM flow_track_override WHERE origin=? AND profile=? AND native_id=?')
        .run(r.provider, r.profile, r.nativeId);
      else this.db.prepare(`INSERT INTO flow_track_override(origin,profile,native_id,track,secondary_mask) VALUES (?,?,?,?,?)
        ON CONFLICT(origin,profile,native_id) DO UPDATE SET track=excluded.track,secondary_mask=excluded.secondary_mask`)
        .run(r.provider,r.profile,r.nativeId,selected[0]??'unassigned',selected.slice(1).reduce((b,t)=>b|bits[t],0));
      this.db.exec('COMMIT');
    } catch (err) { this.db.exec('ROLLBACK'); throw err; }
    return this.snapshot();
  }
  snapshot(): FlowSnapshot {
    this.db.exec('BEGIN');
    try {
      const result = this.project();
      this.db.exec('COMMIT');
      return result;
    } catch (err) { this.db.exec('ROLLBACK'); throw err; }
  }
  private project(): FlowSnapshot {
    const groups = new Map<FlowLaneId, Map<string, FlowProject>>(lanes.map(l => [l, new Map()]));
    const items = this.db.prepare('SELECT id,name,intent,confirmed_progress FROM work_item ORDER BY name,id').all();
    const explicitTracks = this.db.prepare('SELECT item_id,track FROM work_item_track ORDER BY rowid').all();
    const tracksByItem = new Map<string,Set<Track>>();
    for (const t of explicitTracks) add(tracksByItem,String(t.item_id),[t.track as Track]);
    const byId = new Map(items.map(i => [String(i.id), i]));
    const itemNames = new Names<string>();
    for (const i of items) itemNames.add(String(i.name),String(i.id));
    const bindings = new Map<string,Set<string>>(), takeovers = new Map<string,Set<string>>();
    for (const b of this.db.prepare('SELECT * FROM work_item_session').all()) add(bindings,key(ref(b)),[String(b.item_id)]);
    for (const b of this.db.prepare('SELECT * FROM work_item_takeover').all()) add(takeovers,key(ref(b)),[String(b.item_id)]);
    const byWorkspace = new Map<string,Set<string>>(), hints = new Map<string,Set<Track>>();
    const seeds = this.db.prepare(`SELECT ${columns} ${visible} ORDER BY s.updated_at DESC,s.origin,s.profile,s.native_id`).all(this.allowed()).map(row => {
      const r = ref(row), id = key(r), dir = workspace(row.cwd), title = norm(text(row.title) ?? '');
      return { row, r, id, dir, title };
    });
    // The catalog is built only from actually observed absolute paths. An inferred
    // path never seeds another project, and duplicate names do not collapse distinct paths.
    const catalog = new Map<string,NonNullable<ReturnType<typeof workspace>>>();
    for (const {dir} of seeds) if (dir && !catalog.has(dir.id)) catalog.set(dir.id,dir);
    const directoryNames = new Names<NonNullable<ReturnType<typeof workspace>>>();
    for (const dir of catalog.values()) directoryNames.add(dir.name,dir);
    const observed = seeds.map(seed => {
      const {id,title} = seed;
      // An explicit but generic/unusable cwd is not an identity anchor. If it is
      // present, do not silently replace it with a different tool's project path.
      const matches = !seed.row.cwd && title ? directoryNames.in(title) : null;
      const imputed = matches?.size === 1;
      const dir = seed.dir ?? (imputed ? matches.values().next().value! : null);
      const names = itemNames.in(title);
      if (dir) {
        // A basename shared by multiple actual paths cannot identify an item.
        // A session title echoing that same name is not independent evidence.
        const ambiguousBasename=directoryNames.ambiguous(dir.name);
        for (const itemId of itemNames.equal(dir.name)) {
          if (ambiguousBasename) names.delete(itemId);
          else names.add(itemId);
        }
      }
      const bound = takeovers.get(id) ?? bindings.get(id);
      const signals = semantic(title);
      if (dir) {
        add(byWorkspace,dir.id,bound ?? names);
        add(hints,dir.id,[...signals,...semantic(dir.name),...(dir.codeRoot ? ['software' as const] : [])]);
      }
      return { ...seed,dir,names,bound,signals,imputed,ambiguousDir:!bound && (matches?.size ?? 0)>1 };
    });
    function group(lane: FlowLaneId, base: string, name: string, itemId: string|null,canonicalId=base) {
      const pool = groups.get(lane)!;
      let g = pool.get(base);
      if (!g) {
        const i = itemId ? byId.get(itemId) : null;
        g = { id: base, canonicalId, itemId, name, intent: text(i?.intent) ?? '', progress: text(i?.confirmed_progress) ?? '',
          takeover: null, sessions: [] };
        pool.set(base,g);
      }
      return g;
    }
    for (const entry of observed) {
      const {row,r,id,dir,names,bound,signals,imputed,ambiguousDir} = entry;
      const candidates = bound ?? new Set([...names,...(dir ? byWorkspace.get(dir.id) ?? [] : [])]);
      const targetId = !ambiguousDir && candidates.size === 1 ? [...candidates][0] : null;
      const item = targetId ? byId.get(targetId) : null;
      // A multi-theme title or the explicit main lines of a single item are
      // affirmative evidence. Disagreement between unrelated siblings in a
      // shared directory is NOT evidence that the individual session is mixed.
      const neighborhood = dir ? hints.get(dir.id)! : new Set<Track>();
      const identityConflict = ambiguousDir || candidates.size > 1;
      const itemTracks = targetId ? [...(tracksByItem.get(targetId)??[])] : [];
      const inferredTracks:Track[] = identityConflict ? [] : itemTracks.length
        ? [...new Set([...itemTracks,...signals])] : signals.length ? signals
        : neighborhood.size===1 ? [...neighborhood] : [];
      const conflict = identityConflict || (!inferredTracks.length && neighborhood.size>1);
      const inferred = inferredTracks[0];
      const tracks = row.override==null ? inferredTracks : row.override==='unassigned' ? []
        : [row.override as Track,...tracksInOrder.filter(t=>t!==row.override&&(bits[t]&Number(row.secondary_mask)))];
      const lane:FlowLaneId = tracks[0] ?? 'unassigned';
      const reason: FlowSession['reason'] = row.override ? 'manual' : conflict ? 'conflict' : bound ? 'bound'
        : imputed || (item && names.size) ? 'name' : item || (dir && !signals.length && neighborhood.size === 1) ? 'cwd'
        : signals.length ? 'semantic' : 'unassigned';
      const independent = !item && !(dir && candidates.size < 2);
      const canonical = item ? 'item:'+targetId : !independent ? 'workspace:'+hash(dir!.id) : 'independent:'+hash(id);
      // A manual move creates a lane-specific view of a project without cloning a session.
      const base = row.override && lane !== (inferred ?? 'unassigned') && !independent ? canonical+':view:'+lane : canonical;
      const name = item ? String(item.name) : !independent ? dir!.name : text(row.title) || `未命名 · ${r.provider} · ${r.nativeId.slice(-8)}`;
      const g = group(lane,base,name,targetId,canonical);
      g.sessions.push({ ...r, id: 'session:'+hash(id), title:text(row.title), updatedAt:text(row.updated_at), archived:row.archived===1,
        compressed:row.compressed===1, visibility:row.visibility as FlowSession['visibility'], stale:false, reason, corrected:row.override!=null,tracks });
      if (targetId && takeovers.get(id)?.has(targetId)) g.takeover = r;
    }
    // User-authored items need no source access. Never echo an inactive/stale takeover or its title.
    const represented = new Set(Array.from(groups.values()).flatMap(pool => Array.from(pool.values(), g => g.itemId)));
    for (const i of items) if (!represented.has(String(i.id))) {
      group(tracksByItem.get(String(i.id))?.values().next().value ?? 'unassigned','item:'+String(i.id),String(i.name),String(i.id));
    }
    return {lanes: lanes.map(id => ({id,projects:[...groups.get(id)!.values()].sort((a,b) =>
      a.name.localeCompare(b.name,'zh-CN') || a.id.localeCompare(b.id))}))};
  }
}
