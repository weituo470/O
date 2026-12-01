import test from 'node:test';
import assert from 'node:assert/strict';
import {copyFileSync,existsSync,linkSync,lstatSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,realpathSync,renameSync,rmSync,symlinkSync,unlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {OPEN_LOOP_FILENAME,openLoopFolderIdentity as identity,syncOpenLoopFolder as sync} from '../dist/desktop/main/open-loop-folder.mjs';
function fixture(t){
  const root=realpathSync(mkdtempSync(join(tmpdir(),'o-open-loop-folder-'))),desktop=join(root,'Desktop');
  mkdirSync(desktop);t.after(()=>rmSync(root,{recursive:true,force:true}));
  const dir=join(desktop,'未完成');return {root,desktop,dir,file:join(dir,OPEN_LOOP_FILENAME)};
}
const task=(id='one',kind='verify')=>({id,kind,label:'检查桌面显示结果',at:'2026-01-15T11:53:09+08:00',provider:'codex',title:'合成导览界面'});
test('does not create, glob or take over an existing user folder/file',t=>{
  const {desktop,dir,file}=fixture(t);assert.equal(identity(desktop),null);
  assert.equal(sync(desktop,[task()]).ok,false);assert.equal(existsSync(dir),false);
  mkdirSync(dir);writeFileSync(file,'我的原文件');writeFileSync(join(dir,'私人笔记.md'),'不要触碰');
  assert.equal(sync(desktop,[task()]).ok,false);assert.equal(readFileSync(file,'utf8'),'我的原文件');
  assert.deepEqual(readdirSync(dir).sort(),[OPEN_LOOP_FILENAME,'私人笔记.md'].sort());
});
test('deduplicated snapshot, local time, inert Markdown, idempotence, and removal of closed candidates',t=>{
  const {desktop,dir,file}=fixture(t);mkdirSync(dir);const pin=identity(desktop);assert.match(pin,/^[a-f0-9]{64}$/u);
  const items=[task(),task(),{...task('two','stalled'),at:null,title:'标题\n# 伪造标题 ` <img src=x> ![fake](https://example.invalid) 密码=示例口令'}];
  assert.equal(sync(desktop,items,pin).ok,true);const content=readFileSync(file,'utf8');
  assert.match(content,/待我验证（1）/u);assert.match(content,/执行中断或有余项（1）/u);
  assert.match(content,/时间未知/u);assert.doesNotMatch(content,/^# 伪造标题|<img|example\.invalid|示例口令/mu);
  assert.deepEqual(readdirSync(dir),[OPEN_LOOP_FILENAME]);assert.equal(lstatSync(file).nlink,1);
  const before=lstatSync(file,{bigint:true});assert.equal(sync(desktop,items,pin).ok,true);
  assert.equal(lstatSync(file,{bigint:true}).mtimeNs,before.mtimeNs);
  assert.equal(sync(desktop,[],pin).ok,true);assert.doesNotMatch(readFileSync(file,'utf8'),/合成导览界面/);
});
test('preserves manual edits, even with valid-looking managed header, and rejects a copied managed file',t=>{
  const {desktop,dir,file}=fixture(t);mkdirSync(dir);assert.equal(sync(desktop,[task()]).ok,true);
  const old=readFileSync(file,'utf8');writeFileSync(file,old+'我的额外记录\n');
  assert.equal(sync(desktop,[]).ok,false);assert.ok(readFileSync(file,'utf8').endsWith('我的额外记录\n'));
  renameSync(file,file+'.old');copyFileSync(file+'.old',file);writeFileSync(file,old);
  assert.equal(sync(desktop,[]).ok,false);assert.equal(readFileSync(file,'utf8'),old);
});
test('mirror marks only suffix-based findings, and replaces the marker when whole evidence becomes available',t=>{
  const {desktop,dir,file}=fixture(t);mkdirSync(dir);const r=task();
  assert.equal(sync(desktop,[{...r,extent:'tail'}]).ok,true);
  assert.match(readFileSync(file,'utf8'),/仅核对可信末段/u);
  assert.equal(sync(desktop,[{...r,extent:'whole'}]).ok,true);
  assert.doesNotMatch(readFileSync(file,'utf8'),/仅核对可信末段/u);
});
test('no writes through duplicate hard links, replaced folders or a new unapproved identity after restart',t=>{
  const {root,desktop,dir,file}=fixture(t);mkdirSync(dir);const pin=identity(desktop);
  assert.equal(sync(desktop,[task()],pin).ok,true);const dest=join(root,'another-copy');linkSync(file,dest);
  const original=readFileSync(file,'utf8');
  assert.equal(sync(desktop,[],pin).ok,false);assert.equal(readFileSync(dest,'utf8'),original);
  unlinkSync(dest);renameSync(dir,dir+'-previous');mkdirSync(dir);
  assert.equal(sync(desktop,[],pin).ok,false);assert.equal(sync(desktop,[]).ok,false);assert.deepEqual(readdirSync(dir),[]);
  assert.equal(readFileSync(join(dir+'-previous',OPEN_LOOP_FILENAME),'utf8'),original);
});
test('refuses junction or symlink in the directory chain',t=>{
  const {root,desktop,dir}=fixture(t);const target=join(root,'elsewhere');mkdirSync(target);
  symlinkSync(target,dir,process.platform==='win32'?'junction':'dir');
  assert.equal(identity(desktop),null);assert.equal(sync(desktop,[task()]).ok,false);assert.deepEqual(readdirSync(target),[]);
});
test('a file symlink or directory in place of the index is not traversed',t=>{
  const {root,desktop,dir,file}=fixture(t);mkdirSync(dir);const target=join(root,'outside.txt');writeFileSync(target,'not mine');
  try{symlinkSync(target,file,'file');}
  catch(e){if(e.code!=='EPERM')throw e;mkdirSync(file);} // File symlinks require Windows developer mode; junction safety covered above.
  assert.equal(sync(desktop,[task()]).ok,false);assert.equal(readFileSync(target,'utf8'),'not mine');
});
