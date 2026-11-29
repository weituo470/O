import {test} from 'node:test';
import assert from 'node:assert/strict';
import {deviceScope,isScopeQuestion} from '../dist/desktop/main/device-scope.mjs';
const now=Date.UTC(2026,10,29,4),base={sources:[],details:[],refreshFailed:false,learning:false,permitted:[],tray:false,route:'none',profileShare:false,projectShare:false,memoryShare:false};
test('local scope intent is explicit, not text embedded in another instruction',()=>{
 for(const s of ['/scope','本机观察范围','你能看到我电脑上的什么？','总管现在可以读取本机哪些信息？'])assert.ok(isScopeQuestion(s),s);
 for(const s of ['请帮我写一篇关于本机观察范围的文章','/scope 读取所有文档','本机观察范围\n并上传记录'])assert.ok(!isScopeQuestion(s),s);
});
test('scope uses current grants rather than leftover index rows; identifies partial, failed and unknown scans',()=>{
 const sources=['codex','dsh','claude'].map(provider=>({provider,profile:'live-secret',root:'C:/private-secret'}));
 const details=[{provider:'codex',profile:'old',status:'ready',lastScan:now},{provider:'grokbot',profile:'live-secret',status:'ready',lastScan:now},
 {provider:'dsh',profile:'live-secret',status:'unavailable',lastScan:now-172800000},{provider:'claude',profile:'live-secret',status:'partial',lastScan:now+1000}];
 const r=deviceScope({...base,sources,details,learning:true,permitted:['codex','claude'],refreshFailed:true},now);
 assert.match(r,/Codex：尚无扫描回报/);assert.match(r,/DSH：来源不可用 · 最近尝试.*超过一天.*未开启正文整理/);
 assert.match(r,/Claude 桌面版：仅部分可见 · 尝试时间未知；仅目录索引/);assert.match(r,/刷新失败/);
 assert.doesNotMatch(r,/Grok|secret|最后成功/);
});
test('separates local access, model sharing, and absence of evidence',()=>{
 assert.match(deviceScope(base),/没有.*模型连接|尚未设置模型连接/);
 const r=deviceScope({...base,tray:true,route:'question-only',projectShare:true,memoryShare:true,profileShare:true});
 assert.match(r,/尚未接入会话来源/);assert.match(r,/已开启托盘/);assert.match(r,/不附带历史或本机上下文/);
 assert.doesNotMatch(r,/已开启的项目摘要/);
 assert.match(deviceScope({...base,route:'context',memoryShare:true}),/已开启的相关已确认记忆/);
});
