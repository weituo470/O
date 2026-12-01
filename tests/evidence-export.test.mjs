import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,readdirSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {buildEvidenceExport,timelineAnswer} from '../dist/desktop/shared/evidence-export.js';
import {defaultEvidenceDir,writeEvidencePng} from '../dist/desktop/main/evidence-export-file.mjs';

const blank={project:'测试岛',previousOwners:[],owner:null,progress:null,candidates:[],conflicts:[]};
const row={id:1,facet:'owner',relation:'current',state:'accepted',value:'乙',effectiveAt:1000,recordedAt:2000,
  evidence:{kind:'user',label:'本人确认',quote:'现在由乙接手',anchor:'private-tech-id'}};
test('三项各自回答，缺口不补猜；候选、冲突、未定日期和目录不能冒充现任',()=>{
 const v={...blank,candidates:[{...row,state:'candidate',value:'候选人'}],conflicts:[{...row,value:'冲突方'}],undated:[row],
   reconstruction:{eligible:2,complete:2,pending:0,partial:0,claims:0,scanned:2,enabled:true,permittedSources:[],availableSources:3}};
 const d=buildEvidenceExport(v,{exportedAt:1,question:'测试岛的进展如何？'});
 assert.equal(d.answer,timelineAnswer(v));assert.equal((d.answer.match(/尚未核实/gu)||[]).length,3);
 assert.doesNotMatch(d.answer,/候选人|冲突方|乙/);assert.deepEqual(d.sections.map(s=>s.status),['unknown','unknown','unknown','pending','conflict','undated']);
 assert.match(d.coverage.join(' '),/完整 2.*未授权/);assert.doesNotMatch(JSON.stringify(d),/private-tech-id/);
});
test('每条肯定结论带原话与时间边界；新旧负责人各归其位',()=>{
 const d=buildEvidenceExport({...blank,owner:row,previousOwners:[{...row,value:'甲',effectiveAt:null}],
   progress:{...row,facet:'progress',value:'联调中，未验收',evidence:{...row.evidence,quote:'联调中，未验收'}}},{exportedAt:1});
 assert.deepEqual(d.sections.map(s=>s.rows[0].value),['甲','乙','联调中，未验收']);assert.match(d.sections[0].rows[0].date,/未注明/);
 assert.equal(d.sections[1].rows[0].quote,'现在由乙接手');assert.equal(d.sections[2].status,'verified');assert.match(d.footer,/不是窗口截图/);
});
test('本地 PNG 唯一文件、不可越界或覆盖；过期回执或错误图片不遗留临时文件',t=>{
 const home=mkdtempSync(join(tmpdir(),'O-evidence-fixture-'));t.after(()=>rmSync(home,{recursive:true,force:true}));
 const dir=defaultEvidenceDir(home),png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/k7kAAAAASUVORK5CYII=','base64');
 assert.throws(()=>writeEvidencePng(dir,'x',Buffer.from('NOT PNG')),/未保存/);
 let n=0;assert.throws(()=>writeEvidencePng(dir,'x',png,()=>++n===1),/权限/);
 assert.deepEqual(readdirSync(dir),[]);const a=writeEvidencePng(dir,'../A:../B',png),b=writeEvidencePng(dir,'../A:../B',png);
 assert.notEqual(a,b);assert.equal(dirname(a),dir);assert.deepEqual(readFileSync(a),png);
 assert.ok(readdirSync(dir).every(f=>f.endsWith('.png')));
});
