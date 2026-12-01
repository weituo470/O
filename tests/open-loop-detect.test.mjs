import {test} from 'node:test';
import assert from 'node:assert/strict';
import {detectOpenLoops as detect} from '../dist/desktop/main/open-loop-detect.mjs';

const u=text=>({role:'user',text});
const a=text=>({role:'assistant',text});
const time='2026-01-01T09:00:00Z';
const request=u('帮我修复导出按钮');
const delivery={...a('已修复导出按钮的错误。请在桌面验证结果。'),id:'receipt-1',at:time};
const normal=[request,delivery];
const card=(key='summary-result',revision=0)=>`【ALL 任务结算卡 v1 · ${key}】
1. 时间：未回报
2. 自评分：86/100｜本地构建通过
3. 消耗 token：未回报
4. 结果与证据：提交了功能与测试
5. 人类评分：默认同自评分
6. 状态与返工：已交付待验收｜${revision}`;

test('must see a user-started task and concrete execution; never materialize chat, plans, or suggestions',()=>{
 for(const turns of [
   [delivery],[request],[u('今天天气怎么样？'),a('我已经整理了天气报告。请查收。')],
   [request,a('我建议先排查导出按钮。如果你同意，我可以生成文件。')],
   [request,a('请确认我要不要开始。')],[request,a('还没有执行，因为缺少权限。')],
   [request,a('如果一切成功，界面就会提示已生成报告。')],[request,a('预期结果：导出成功。')],
   [u('先讨论是否开发这个页面，不要动手。'),delivery],[request,a('没有生成文件，等你确认。')],
   [u('请写一份结算卡模板'),a(card())],
   [request,a('参考格式：\n'+card())],[request,a('这是邮件引用：\n> '+card().replaceAll('\n','\n> '))],
   [request,a('```txt\n'+card()+'\n```')],[request,a('下面是用户粘贴的内容：\n> 已修复导出，等待你验证。')],
   [request,{role:'tool',text:'已修复导出，测试通过。'}],[request,a('{"type":"event","text":"已修复功能"}')],
 ])assert.deepEqual(detect(turns),[],JSON.stringify(turns));
});
test('verify vs stalled, ordering is by native turn sequence and identifiers do not leak text',()=>{
 const [result]=detect(normal);assert.equal(result.kind,'verify');assert.equal(result.at,'2026-01-01T09:00:00.000Z');
 assert.ok(result.label.includes('导出'));assert.ok(/^[a-f0-9]{24}$/.test(result.id));
 assert.deepEqual(detect([...normal,delivery]),[result]);
 assert.deepEqual(detect([u('兰花开了吗？'),a('是的。'),...normal]),[result]);
 const p=detect([request,a('已完成导出按钮布局，但还没完成无障碍适配。')]);assert.equal(p.length,1);assert.equal(p[0].kind,'stalled');
 assert.equal(detect([request,a('已完成导出按钮布局。如果无法完成验证，请告诉我。')])[0].kind,'verify');
 const q=detect([...normal,a('还缺少素材，目前无法继续。')]);assert.equal(q.length,1);assert.equal(q[0].kind,'stalled');
 const privateResult=detect([u('帮我导出 myprivate-workspace-token 数据'),a('导出成功。附件中有结果。')]);
 assert.equal(privateResult.length,1);assert.doesNotMatch(JSON.stringify(privateResult),/myprivate|workspace-token|附件中有结果/u);
});
test('only human explicit acceptance/cancellation closes; a rating, quoted text or unrelated conversation does not',()=>{
 for(const reply of ['实测正常','测试通过了，谢谢','我验证过了，没有问题。','不用再做了','可以收口'])assert.deepEqual(detect([...normal,u(reply)]),[],reply);
 assert.deepEqual(detect([...normal,u('收到。'),u('测试通过')]),[]);
 assert.deepEqual(detect([...normal,u('我给你九十分'),u('实测正常')]),[]);
 for(const reply of ['我给你九十分','收到','这是不是验证通过了？','如果测试通过再告诉我','我的手机驱动验收通过','“验收通过”','以后我验收通过之后再跟你说','今天天气真好']){
   assert.equal(detect([...normal,u(reply)]).length,1,reply);
 }
 assert.equal(detect([...normal,a('用户已确认验收通过。')]).length,1);
 assert.equal(detect([request,a(card())])[0].kind,'verify');
 assert.deepEqual(detect([request,a(card()),u('验收通过。')]),[]);
});
test('topic switches preserve prior deliveries, explicit scope closes only the uniquely matching subject',()=>{
 const second=[u('开发报表页面'),a('已生成页面原型，请你测试。')];
 const two=detect([...normal,...second]);assert.equal(two.length,2);
 assert.deepEqual(detect([...normal,...second,u('导出按钮验收通过。')]),[two[1]]);
 assert.deepEqual(detect([...normal,...second,u('我测试了，导出按钮没有问题。')]),[two[1]]);
 assert.deepEqual(detect([...normal,...second,u('测试通过的是导出按钮。')]),[two[1]]);
 assert.deepEqual(detect([...normal,...second,u('我测试了，蓝牙驱动没有问题。')]),two);
 assert.deepEqual(detect([...normal,...second,u('实测正常。')]),[two[0]]);
 assert.deepEqual(detect([...normal,u('晚饭吃什么？'),a('西红柿炒蛋。'),u('验收通过')]),[two[0]]);
});
test('negative human validation is a revision, not acceptance; next delivery has a new stable id',()=>{
 const baseline=detect(normal)[0],redo=detect([...normal,u('实测还是失败，需要返工。')]);
 assert.equal(redo.length,1);assert.equal(redo[0].kind,'stalled');assert.equal(redo[0].id,baseline.id);
 const next=detect([...normal,u('测试未通过。'),{...delivery,id:'receipt-2'}]);
 assert.equal(next.length,1);assert.equal(next[0].kind,'verify');assert.notEqual(next[0].id,baseline.id);
 const cards=[request,a(card()),u('请修复导出边界情况'),a(card('summary-result',1))];
 assert.equal(detect(cards).length,1);
 const rework=detect([...normal,u('请再改一下。'),{...delivery,id:'receipt-2'}]);
 assert.equal(rework.length,1);assert.equal(rework[0].kind,'verify');assert.notEqual(rework[0].id,baseline.id);
});
test('identical requests with no ids are not collapsed, explicit abortion needs actual execution',()=>{
 const turns=[request,a('已修复导出按钮。')];const two=detect([...turns,...turns]);
 assert.equal(two.length,2);assert.notEqual(two[0].id,two[1].id);assert.deepEqual(detect(turns)[0],two[0]);
 const abort=card().replace('已交付待验收','已中止').replace('提交了功能与测试','未开始，缺少授权');
 assert.deepEqual(detect([request,a(abort)]),[]);
 assert.equal(detect([...normal,a(abort)])[0].kind,'stalled');
 assert.equal(detect([request,a(abort.replace('未开始，缺少授权','已生成测试文件，随后被阻塞'))])[0].kind,'stalled');
});
test('separate deliveries in one chat remain actionable without leaking user phrases or project names',()=>{
 const mixed=detect([u('给我开发保密代号Athemo的PDF报表导出'),a('导出成功。请在本机复测。'),
   u('请修复Northowl的会话跳转'),a('已修复跳转。请在桌面验证。'),
   u('请修复Spacebox输入框的截图粘贴'),a('已修复。请你体验。'),
   u('开发Copperhouse新功能'),a('已实现。')]);
 assert.equal(mixed.length,4);const labels=mixed.map(x=>x.label);
 assert.match(labels[0],/PDF.*报表.*导出/u);assert.match(labels[1],/会话.*跳转.*实机验证/u);
 assert.match(labels[2],/输入框.*截图.*粘贴/u);assert.match(labels[3],/^任务：/u);
 assert.doesNotMatch(labels.join(' '),/Athemo|Northowl|Spacebox|Copperhouse|保密代号/u);
});
