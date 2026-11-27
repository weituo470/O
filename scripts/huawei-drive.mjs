// Local side of the Huawei Drive workflow. No HTTP, accounts or credentials.
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { constants, copyFile, mkdir, mkdtemp, readdir, realpath, rename, rm, stat } from 'node:fs/promises';
import { basename, join, relative, isAbsolute, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const core = fileURLToPath(new URL('./cloud-backup.mjs', import.meta.url));
const usage = 'probe | backup [--sync-dir <已有的华为同步目录>] | list | verify <下载包> [原包] | lookup <备份包> <项目或会话标题关键词> | restore <备份包>';
const inside = (base, p) => {
  const r = relative(base,p);
  return r === '' || (!isAbsolute(r) && r !== '..' && !r.startsWith('..'+sep));
};
const exists = async p => { try {await stat(p); return true;} catch(e){ if(e.code==='ENOENT')return false; throw e; } };
async function digest(file) {
  const h = createHash('sha256'); for await (const b of createReadStream(file)) h.update(b); return h.digest('hex');
}
function run(...args) {
  const result = spawnSync(process.execPath,[core,...args], {stdio:['ignore','ignore','pipe'],encoding:'utf8'});
  if(result.error || result.status!==0) throw new Error(result.error?.message || result.stderr?.trim() || '备份工具失败');
}
async function main(){
  const [mode,...args] = process.argv.slice(2);
  if(!process.env.LOCALAPPDATA || !process.env.APPDATA) throw new Error('此入口供 Windows 使用。');
  const root = join(process.env.LOCALAPPDATA,'ALL-Backup'), outbox=join(root,'outbox'), keys=join(root,'keys');
  const data=resolve(process.env.ALL_DATA_DIR||join(process.env.APPDATA,'ALL'));
  const prodKey=join(keys,'recovery.key'), probeKey=join(keys,'probe-only.key');
  const id=new Date().toISOString().replace(/[:.]/g,'-')+'-'+randomUUID();
  const validName = /^ALL-(probe|workspace)-[a-z0-9-]+\.allbak$/i;
  if(mode==='list' && args.length===0) {
    const files=await exists(outbox)?(await readdir(outbox)).filter(n=>validName.test(n)).sort().reverse():[];
    console.log(JSON.stringify({localOutbox:outbox,files},null,2)); return;
  }
  if(mode==='backup'||mode==='probe'){
    if(args.length && !(mode==='backup'&&args.length===2&&args[0]==='--sync-dir'&&isAbsolute(args[1])))throw new Error(usage);
    let syncRoot;
    if(args.length){
      syncRoot=await realpath(args[1]);
      if(!(await stat(syncRoot)).isDirectory() || [root,data].some(p=>inside(syncRoot,p)||inside(p,syncRoot))) throw new Error('同步目录须独立于 ALL 数据和恢复密钥所在目录。');
    }
    await mkdir(outbox,{recursive:true,mode:0o700}); await mkdir(keys,{recursive:true,mode:0o700});
    const probe=mode==='probe', kind=probe?'probe':'workspace', key=probe?probeKey:prodKey;
    if(!probe && !(await exists(join(data,'all.sqlite')))) throw new Error('未找到 ALL 数据库；未创建备份。');
    if(!await exists(key)){
      if((await readdir(outbox)).some(n=>n.startsWith('ALL-'+kind+'-')))throw new Error('已有备份但缺少原恢复密钥；请从独立保管处找回，不能自动换钥。');
      run('keygen','--key',key);
    }
    const temp=await mkdtemp(join(root,'job-')), filename='ALL-'+kind+'-'+id+'.allbak', file=join(outbox,filename);
    try{
      let src=join(data,'all.sqlite');
      if(probe){
        const {openWorkspace}=await import('../dist/desktop/main/db/workspace.mjs');
        src=join(temp,'fixture.sqlite'); const db=openWorkspace(src);
        try { db.prepare('INSERT INTO workspace_meta(key,value) VALUES(?,?)').run('backup-probe','synthetic:'+filename); }
        finally{db.close();}
      }
      run('pack','--db',src,'--key',key,'--out',file);
      const check=join(temp,'roundtrip.sqlite'); run('restore','--in',file,'--key',key,'--out',check);
      if(probe){
        const db=new DatabaseSync(check,{readOnly:true});try {
          if(db.prepare("SELECT value FROM workspace_meta WHERE key='backup-probe'").get()?.value!=='synthetic:'+filename)throw new Error('测试记录未恢复');
        } finally{db.close();}
      }
      const sha256=await digest(file); let staged;
      if(syncRoot){
        const sub=join(syncRoot,'ALL-Backups');await mkdir(sub,{recursive:true});
        if(!inside(syncRoot,await realpath(sub)))throw new Error('备份子目录指向同步根以外。');
        staged=join(sub,filename); const part=join(sub,'.'+randomUUID()+'.partial');
        await copyFile(file,part,constants.COPYFILE_EXCL);
        try{ if(await digest(part)!==sha256)throw new Error('同步队列副本校验失败'); if(await exists(staged))throw new Error('拒绝覆盖已有版本'); await rename(part,staged); }
        finally{await rm(part,{force:true});}
      }
      console.log(JSON.stringify({state:staged?'staged-not-cloud-verified':'local-roundtrip-ok',file,bytes:(await stat(file)).size,sha256,staged},null,2));
    }finally{await rm(temp,{recursive:true,force:true});}
    return;
  }
  if((mode==='verify' && [1,2].includes(args.length)) || (mode==='restore' && args.length===1) || (mode==='lookup' && args.length===2)){
    const input=await realpath(args[0]);
    const term=mode==='lookup'?args[1].trim().toLowerCase():'';
    if(mode==='lookup' && (!term || term.length>256))throw new Error('请提供 1–256 个字符的标题关键词。');
    const name=(mode==='verify'&&args[1])?basename(args[1]):basename(input);
    if(!validName.test(name))throw new Error('选择原始 .allbak 文件；verify 可附原包名（如下载时被浏览器改名）。');
    const probe=name.startsWith('ALL-probe-'), key=probe?probeKey:prodKey;
    if(mode==='verify'){
      const original=await realpath(join(outbox,name));
      if(original.toLowerCase()===input.toLowerCase())throw new Error('请选择从云端另行下载的文件，而不是本地原包。');
      if(await digest(original)!==await digest(input))throw new Error('SHA-256 与本地原包不符。');
    }
    const parent=join(root,mode==='restore'?'restored':'checks'); await mkdir(parent,{recursive:true});
    const target=await mkdtemp(join(parent,'copy-')); const restored=join(target,'all.sqlite');
    try{
      run('restore','--in',input,'--key',key,'--out',restored);
      if(probe){const db=new DatabaseSync(restored,{readOnly:true});try{if(db.prepare("SELECT value FROM workspace_meta WHERE key='backup-probe'").get()?.value!=='synthetic:'+name)throw new Error('测试记录不匹配');}finally{db.close();}}
      if(mode==='lookup'){
        const db=new DatabaseSync(restored,{readOnly:true});
        try{
          db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF;');
          const projects=db.prepare('SELECT name,confirmed_progress FROM work_item WHERE instr(lower(name),?)>0 ORDER BY updated_at DESC LIMIT 20').all(term);
          const sessions=db.prepare('SELECT s.origin,s.title FROM session_directory s JOIN index_source p ON p.provider=s.origin AND p.configured_profile=s.configured_profile AND p.active_profile=s.profile AND p.enabled=1 WHERE instr(lower(s.title),?)>0 ORDER BY s.updated_at DESC LIMIT 20').all(term);
          console.log(JSON.stringify({state:'read-only-lookup',projects,sessions,limitPerType:20},null,2));
        }finally{db.close();}
        return;
      }
      console.log(JSON.stringify({state:mode==='verify'?'copy-hash-and-restore-verified':'restored-to-separate-directory',sha256:await digest(input),restored:mode==='restore'?restored:undefined},null,2));
    } finally {if(mode!=='restore')await rm(target,{recursive:true,force:true});}
    return;
  }
  throw new Error(usage);
}
main().catch(e=>{console.error(e.message);process.exitCode=1;});
