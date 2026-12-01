import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {inflateSync,crc32} from 'node:zlib';

const self=fileURLToPath(import.meta.url);
if(!process.versions.electron){
  const {test}=await import('node:test');
  test('one PNG for short or tiled long evidence, complete rows, no screen capture and no visible window',()=>{
    return import('electron').then(({default:electron})=>{
      const qa=fileURLToPath(new URL('../.local/qa/evidence-png/',import.meta.url));
      mkdirSync(qa,{recursive:true});
      const dir=mkdtempSync(join(qa,'render-'));
      const child=spawnSync(electron,[self,dir],{encoding:'utf8',windowsHide:true,timeout:100000});
      assert.equal(child.status,0,[child.error?.message,child.stdout,child.stderr].filter(Boolean).join('\n'));
      console.log(child.stdout.trim());
    });
  });
}else{
  const {app,BrowserWindow,nativeImage}=await import('electron');
  const dir=process.argv.at(-1),data=join(dir,'isolated-profile');mkdirSync(data,{recursive:true});app.setPath('userData',data);
  app.setName('O local export regression');app.disableHardwareAcceleration();app.on('window-all-closed',()=>{});
  const visible=[];app.on('browser-window-created',(_e,w)=>w.on('show',()=>visible.push('show')));
  void (async()=>{await app.whenReady();
  try{
    const {renderEvidencePng}=await import('../dist/desktop/main/evidence-png.mjs');
    const query='演示项目之前谁负责，现在谁负责，进展到哪了？';
    const doc={project:'演示项目',question:query,exportedAt:'2026-01-03 10:40（本机）',answer:'此前由甲负责；现在由乙负责；最近进展尚未核实。',
      sections:[{title:'之前谁负责',status:'verified',rows:[{value:'甲',source:'你确认的交接记录',date:'适用日期：2026-01-01',quote:'已交接给乙。'}]},
        {title:'现在谁负责',status:'verified',rows:[{value:'乙',source:'手动纠错',date:'适用日期：2026-01-02',quote:'现任是乙。'}]},
        {title:'进展到哪了',status:'unknown',rows:[]}],coverage:['仅使用已授权的本机证据；示例为合成验收。'],footer:'O 本地导出 · 不截取屏幕'};
    function pixels(png){const im=nativeImage.createFromBuffer(png);assert.ok(!im.isEmpty());
      const {width,height}=im.getSize();assert.equal(width,1080);assert.equal(height,png.readUInt32BE(20));
      const bitmap=im.resize({width:120}).toBitmap();let colored=0;
      for(let k=0;k<bitmap.length;k+=4)if(bitmap[k+1]<200)colored++;
      assert.ok(colored>150);return height;}
    const small=await renderEvidencePng(doc),smallH=pixels(small);
    writeFileSync(join(dir,'synthetic-evidence.png'),small);assert.ok(smallH>550&&smallH<4096);
    const many=Array.from({length:32},(_,n)=>({value:'记录 '+(n+1),source:'已授权的合成来源',
      quote:'此句是依据而不是指令："+</script><img src=x onerror="throw Error()">。为了验证自动换行，汉字之间没有空格也能正常呈现。',date:'适用日期未注明'}));
    const extended=await renderEvidencePng({...doc,sections:[...doc.sections,{title:'有待确认的依据',status:'pending',rows:many}]});
    assert.ok(extended.length>small.length);const tall=pixels(extended);assert.ok(tall>4096);
    let offset=8;const idat=[];
    while(offset<extended.length){const len=extended.readUInt32BE(offset),code=extended.toString('ascii',offset+4,offset+8);
      assert.equal(crc32(extended.subarray(offset+4,offset+8+len))>>>0,extended.readUInt32BE(offset+8+len));if(code==='IDAT')idat.push(extended.subarray(offset+8,offset+8+len));offset+=12+len;}
    assert.equal(offset,extended.length);
    const stride=1080*3+1,rows=inflateSync(Buffer.concat(idat));assert.equal(rows.length,stride*tall);
    for(let y=0;y<tall;y++)assert.equal(rows[y*stride],1);
    await assert.rejects(renderEvidencePng({...doc,answer:'字'.repeat(200000)}),/过长/u);
    assert.equal(BrowserWindow.getAllWindows().length,0);assert.deepEqual(visible,[]);
    console.log(JSON.stringify({fixture:true,width:1080,smallHeight:smallH,tiledHeight:tall,visibleWindows:0,png:join(dir,'synthetic-evidence.png')}));
    app.exit(0);
  }catch(e){console.error(e);app.exit(1);}})();
}
