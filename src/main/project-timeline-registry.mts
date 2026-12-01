import type {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import type {ProjectSourceReport} from './steward-project-sources.mjs';
import type {ProjectTimeline,TimelineEvidence} from './project-timeline.mjs';

const hash=(...x:string[])=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const norm=(x:string)=>x.normalize('NFKC').trim().toLowerCase();
export type RegistryRead=(project:string)=>ProjectSourceReport|null;
/** A registry role is the project's role, NOT a person. A task name is NOT a
 * finished deliverable. Only project-specific statements of observed progress
 * can become undated candidates, and are rechecked against the original. */
export class RegistryTimeline{
  constructor(private db:DatabaseSync,private read?:RegistryRead){
    db.exec(`CREATE TABLE IF NOT EXISTS timeline_registry_grant(id INTEGER PRIMARY KEY,epoch TEXT NOT NULL);
      INSERT OR IGNORE INTO timeline_registry_grant VALUES(1,lower(hex(randomblob(16))));
      CREATE TRIGGER IF NOT EXISTS timeline_registry_permission AFTER INSERT ON steward_settings WHEN NEW.key='learning-v1'
        BEGIN UPDATE timeline_registry_grant SET epoch=lower(hex(randomblob(16))) WHERE id=1; END;
      CREATE TRIGGER IF NOT EXISTS timeline_registry_permission_upd AFTER UPDATE OF value ON steward_settings WHEN NEW.key='learning-v1'
        BEGIN UPDATE timeline_registry_grant SET epoch=lower(hex(randomblob(16))) WHERE id=1; END;
      CREATE TABLE IF NOT EXISTS timeline_registry_locator(anchor TEXT PRIMARY KEY,title TEXT NOT NULL);`);
  }
  private grant(){return this.db.prepare("SELECT epoch FROM timeline_registry_grant WHERE id=1 AND 1=(SELECT value FROM steward_settings WHERE key='learning-v1')").get()?.epoch;}
  private entries(title:string){
    const g=this.grant();if(typeof g!=='string'||!this.read)return [];
    const report=this.read(title);if(!report)return [];
    const exact=report.entries.filter(x=>norm(x.name)===norm(title));if(exact.length!==1)return [];
    const p=exact[0],exclusive=report.entries.filter(x=>x.folderKey===p.folderKey).length===1;
    return p.hints.filter(h=>['项目登记 · 登记状态','项目登记 · 上次任务',...(exclusive?['STATUS.md']:[])].includes(h.source)
      &&/(?:已(?:经)?(?:完成|实现|交付|通过|跑通|验收|修复|上线|发布|合并|部署)|(?:正在|目前在)(?:验证|联调|测试|开发|调试|修复))/u.test(h.text)
      &&!/[?？]|如果|预计|目标是|应当|希望|计划|是否|争取|示例|尚未确认|可能/u.test(h.text))
      .map(h=>({value:h.text,generation:'registry:'+g,label:h.source,anchor:'registry:'+hash(p.key,h.source,h.text),quote:h.text}));
  }
  sync(title:string,projectKey:string,ledger:ProjectTimeline){
    for(const e of this.entries(title)){
      this.db.prepare('INSERT OR IGNORE INTO timeline_registry_locator VALUES(?,?)').run(e.anchor,title);
      ledger.ingest({project:projectKey,facet:'progress',value:e.value,effectiveAt:null,mode:'candidate',evidence:{kind:'workspace',label:e.label,quote:e.quote,anchor:e.anchor,generation:e.generation}});
    }
  }
  visible(e:TimelineEvidence){
    if(e.kind!=='workspace'||!e.generation.startsWith('registry:'))return false;
    const title=this.db.prepare('SELECT title FROM timeline_registry_locator WHERE anchor=?').get(e.anchor)?.title;
    return typeof title==='string'&&this.entries(title).some(r=>r.anchor===e.anchor&&r.generation===e.generation);
  }
}
