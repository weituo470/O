import test from 'node:test';
import assert from 'node:assert/strict';
import {backgroundDesk} from '../dist/desktop/main/background-desktop.mjs';
import {proposedStep} from '../dist/desktop/shared/background-desktop.js';
const app='Fixture.exe',steps='填写「名称」=META\n点击「保存」\n核对「结果」';
function fixture(){const w={pid:42,hwnd:10,foreground_process:false},calls=[],elems=[{label:'名称',actions:['type']},{label:'保存',actions:['click']}];let token=0;
 const f={w,calls,elems,choose:()=>[w],action:(t,a)=>{if(t==='click_element')elems.push({label:'结果',actions:[]});return {status:'submitted',delivery:'background'};}};
 const desk=backgroundDesk(async()=>({close(){},call:async(t,a)=>{calls.push({t,a});if(t==='list_windows')return {windows:f.choose()};
   if(t==='inspect_window')return {...w,snapshot:String(++token),elements:elems.map((e,i)=>({...e,element_token:token+':'+i}))};
   assert.equal(a.snapshot,String(token));return f.action(t,a);}}));return {...f,f,desk};}
test('one named window: inspected labels can be selectively proposed to a model; fresh per-action tokens, checked result, no replay',async()=>{
 const {desk,calls}=fixture();const view=await desk.run(5,'inspect',app,'');assert.deepEqual(view.controls,['名称','保存']);
 assert.equal(desk.validLabels(5,app,['保存']),true);assert.equal(desk.validLabels(6,app,['保存']),false);assert.equal(desk.validLabels(5,app,['unknown']),false);
 assert.deepEqual(await desk.run(5,'run',app,steps),{completed:3,controls:['名称','保存','结果'],note:'已核对最后指定的控件可见；这不代表业务结果已验收。'});
 const names=calls.map(x=>x.t);assert.deepEqual(names,['list_windows','inspect_window','list_windows','inspect_window','type_element','inspect_window','click_element','inspect_window']);
 assert.equal((await desk.run(5,'run',app,steps)).completed,0);assert.equal(calls.length,names.length);
});
test('foreground, ambiguous windows, changed handle, duplicate controls, nonbusiness controls: no actions',async()=>{
 for(const k of ['front','duplicate','moved','labels','chrome']){
   const {desk,w,f,elems,calls}=fixture();await desk.run(5,'inspect',app,'');
   if(k==='front')w.foreground_process=true;if(k==='duplicate')f.choose=()=>[w,w];if(k==='moved')w.hwnd++;if(k==='labels')elems.push(elems[1]);
   if(k==='chrome')elems.splice(0,elems.length,{label:'关闭',actions:['click']});
   assert.equal((await desk.run(5,'run',app,k==='chrome'?'点击「关闭」':'点击「保存」')).completed,0);assert.ok(!calls.some(x=>x.t==='click_element'));
 }
});
test('changing to foreground after dispatch stops without a second attempt; stop revokes plan',async()=>{
 const {desk,f,calls}=fixture();await desk.run(5,'inspect',app,'');f.action=()=>{throw Error('guard');};
 assert.match((await desk.run(5,'run',app,'点击「保存」\n点击「保存」')).note,/可能已生效/);assert.equal(calls.filter(x=>x.t==='click_element').length,1);
 await desk.run(5,'inspect',app,'');desk.stop(5);assert.equal((await desk.run(5,'run',app,steps)).completed,0);
});
test('model cannot propose arbitrary actions, labels, scripts or additional steps',()=>{
 assert.equal(proposedStep('点击 1',['确认']),'点击「确认」');assert.equal(proposedStep('填写 1=META',['名称']),'填写「名称」=META');
 for(const s of ['点击 9','点击 1\n点击 1','run xyz','填写 1','点击 1=123'])assert.throws(()=>proposedStep(s,['名称']));
});
