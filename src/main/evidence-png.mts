import {randomUUID} from 'node:crypto';
import type {EvidenceExportDoc} from '../shared/evidence-export.js';

// No window capture, DOM extraction, clipboard, disk, model, remote fonts or images.
// This function is serialised into an ephemeral sandbox. Keep its code self-contained.
async function drawEvidence(doc:EvidenceExportDoc):Promise<string> {
  const W=1080, M=68, R=W-M, L=R-M, MAX_H=64000;
  const base=document.createElement('canvas'), metric=base.getContext('2d')!;
  const family='"Segoe UI","Microsoft YaHei UI","PingFang SC","Microsoft YaHei","Noto Sans CJK SC",sans-serif';
  const colors={ink:'#212133', muted:'#5c6172', subtle:'#717784', accent:'#50409a', line:'#dce0e7', tint:'#f2f1f9', paper:'#ffffff', teal:'#226650'};
  const font=(size:number,weight:number)=>`${weight} ${size}px ${family}`;
  const parts=new Intl.Segmenter('zh-CN',{granularity:'word'}),chars=new Intl.Segmenter('zh-CN',{granularity:'grapheme'});
  type Op={top:number;bottom:number;paint:(c:CanvasRenderingContext2D)=>void};
  const ops:Op[]=[];
  function rect(x:number,y:number,w:number,h:number,color:string,r=0){
    ops.push({top:y,bottom:y+h,paint(c){c.fillStyle=color;
      if(r){c.beginPath();c.roundRect(x,y,w,h,r);c.fill();}else c.fillRect(x,y,w,h);}});
  }
  function single(s:string,x:number,y:number,size:number,weight:number,color:string){
    ops.push({top:y-2,bottom:y+size*1.55,paint(c){c.font=font(size,weight);c.textBaseline='alphabetic';c.fillStyle=color;c.fillText(s,x,y+size);}});
  }
  function lines(raw:string,width:number,size:number,weight:number){
    metric.font=font(size,weight);
    const fits=(s:string)=>metric.measureText(s).width<=width-3;
    const all:string[]=[];
    for(const block of raw.replace(/\r\n?/gu,'\n').split('\n')){
      let line='';
      for(const {segment} of parts.segment(block)){
        if(fits(line+segment)){line+=segment;continue;}
        if(line){all.push(line.trimEnd());line='';}
        let segmentLeft=segment.trimStart();if(!segmentLeft)continue;
        if(fits(segmentLeft)){line=segmentLeft;continue;}
        for(const {segment:g} of chars.segment(segmentLeft)){
          if(line&&!fits(line+g)){all.push(line);line='';}line+=g;
        }
      }
      all.push(line.trimEnd());
    }
    return all;
  }
  function words(s:string,x:number,y:number,width:number,size:number,weight:number,color:string,leading:number){
    if(!s)return y;
    for(const line of lines(s,width,size,weight)){single(line,x,y,size,weight,color);y+=leading;
      if(y>MAX_H)throw Error('内容过长，单张长图无法完整容纳，未保存。');}
    return y;
  }
  function label(s:string,x:number,y:number){single(s,x,y,20,650,colors.muted);}
  // The mark and every glyph are drawn from local primitives/system fonts.
  ops.push({top:46,bottom:89,paint(c){c.strokeStyle=colors.accent;c.lineWidth=7;c.beginPath();c.ellipse(M+20,68,16,15,-0.45,0,2*Math.PI);c.stroke();}});
  single('O 证据导出',M+55,49,26,700,colors.ink);
  const right='项目记忆';metric.font=font(22,600);
  single(right,R-metric.measureText(right).width,52,22,600,colors.muted);
  rect(M,105,L,2,colors.line);
  let y=words(doc.project,M,133,L,57,750,colors.ink,75)+12;
  const start=y,question=lines(doc.question,L-56,27,550);
  const qh=question.length*41+40;rect(M,start,L,qh,colors.tint,10);
  for(let i=0;i<question.length;i++)single(question[i],M+27,start+17+i*41,27,550,colors.accent);
  y+=qh+36;label('总管回答',M,y);y+=38;
  y=words(doc.answer,M,y,L,28,520,colors.ink,45)+32;
  rect(M,y,L,2,colors.line);y+=26;
  const styles={verified:['已核实','#dff2e9','#215f48'],unknown:['尚未核实','#eceff3','#505a68'],pending:['待确认','#fff0cf','#7a5015'],
    conflict:['有冲突','#fce6e2','#8a4237'],undated:['日期不详','#e9e8f8','#554a91']};
  for(let i=0;i<doc.sections.length;i++){
    const section=doc.sections[i],tone=styles[section.status],size=19,weight=600;
    metric.font=font(size,weight);const tagw=Math.ceil(metric.measureText(tone[0]).width)+34;
    const header=y;single(String(i+1).padStart(2,'0'),M,header+5,23,600,colors.subtle);
    y=words(section.title,M+64,header,L-64-tagw-28,32,700,colors.ink,46);
    rect(R-tagw,header+3,tagw,38,tone[1],19);single(tone[0],R-tagw+17,header+9,size,weight,tone[2]);
    y=Math.max(y,header+47);
    for(const item of section.rows){
      y+=12;y=words(item.value,M+64,y,L-64,27,610,colors.ink,41);
      const from=y+7;let yy=from+12;
      yy=words(item.source?'依据 · '+item.source:'依据',M+88,yy,L-93,21,630,colors.accent,33);
      yy=words(item.quote,M+88,yy+4,L-93,24,450,colors.muted,38);
      if(item.date)yy=words(item.date,M+88,yy+6,L-93,19,450,colors.subtle,29);
      rect(M+64,from,4,yy-from+9,'#c6c0e4',2);y=yy+19;
    }
    y+=22;rect(M,y,L,1,colors.line);y+=24;
  }
  label('本机核对范围',M,y);y+=36;
  for(const s of doc.coverage)y=words(s,M,y,L,22,450,colors.muted,35)+5;
  y+=20;rect(M,y,L,2,colors.line);y+=20;
  y=words(doc.footer,M,y,L,20,480,colors.muted,31);
  y=words('导出时间：'+doc.exportedAt,M,y+6,L,19,450,colors.subtle,29);
  const H=Math.ceil(y+47);
  if(H>MAX_H)throw Error('内容过长，单张长图无法完整容纳，未保存。');
  const paint=(canvas:HTMLCanvasElement,top:number,height:number)=>{
    canvas.width=W;canvas.height=height;
    const c=canvas.getContext('2d',{alpha:false,willReadFrequently:H>4096})!;
    c.fillStyle=colors.paper;c.fillRect(0,0,W,height);c.translate(0,-top);
    for(const o of ops)if(o.bottom>top&&o.top<top+height)o.paint(c);
    return c;
  };
  if(H<=4096){paint(base,0,H);return base.toDataURL('image/png').split(',')[1];}
  // Very tall images can exceed a GPU-sized canvas. Rasterise independent
  // strips, stream RGB scanlines into ONE PNG, preserving all evidence.
  const deflate=new CompressionStream('deflate'),encoded=new Response(deflate.readable).arrayBuffer();
  const writer=deflate.writable.getWriter(),step=256;
  for(let top=0;top<H;top+=step){
    const h=Math.min(step,H-top),canvas=document.createElement('canvas'),c=paint(canvas,top,h);
    const pixels=c.getImageData(0,0,W,h).data,filtered=new Uint8Array((1+W*3)*h);
    let k=0,j=0;
    for(let iy=0;iy<h;iy++){filtered[k++]=1;let r=0,g=0,b=0;
      for(let ix=0;ix<W;ix++,j+=4){filtered[k++]=pixels[j]-r;filtered[k++]=pixels[j+1]-g;filtered[k++]=pixels[j+2]-b;
        r=pixels[j];g=pixels[j+1];b=pixels[j+2];}}
    await writer.write(filtered);canvas.width=canvas.height=1;
  }
  await writer.close();
  const compressed=new Uint8Array(await encoded);
  if(compressed.length>31*1024*1024)throw Error('长图文件过大，未保存。');
  const table=Uint32Array.from({length:256},(_,i)=>{let v=i;for(let n=0;n<8;n++)v=(v&1)?(v>>>1)^0xedb88320:v>>>1;return v;});
  const bytes=new Uint8Array(57+compressed.length);bytes.set([137,80,78,71,13,10,26,10]);
  const dv=new DataView(bytes.buffer);let cursor=8;
  function chunk(name:string,data:Uint8Array){
    dv.setUint32(cursor,data.length);cursor+=4;const from=cursor;
    for(const a of name)bytes[cursor++]=a.charCodeAt(0);bytes.set(data,cursor);cursor+=data.length;
    let crc=0xffffffff;for(let p=from;p<cursor;p++)crc=(crc>>>8)^table[(crc^bytes[p])&255];
    dv.setUint32(cursor,(crc^0xffffffff)>>>0);cursor+=4;
  }
  const ihdr=new Uint8Array(13),hdr=new DataView(ihdr.buffer);
  hdr.setUint32(0,W);hdr.setUint32(4,H);ihdr[8]=8;ihdr[9]=2;
  chunk('IHDR',ihdr);chunk('IDAT',compressed);chunk('IEND',new Uint8Array());
  const str:string[]=[];
  for(let i=0;i<bytes.length;i+=16384)str.push(String.fromCharCode(...bytes.subarray(i,i+16384)));
  return btoa(str.join(''));
}

// Chromium retains session partitions until process exit. One private,
// in-memory partition per O run avoids accumulating one partition per export;
// the empty renderer document itself is destroyed after every drawing.
const sandboxPartition='evidence-export-'+randomUUID();
let active=false;
/** Produce a local semantic evidence image. Only pass a fresh, permission-filtered main-process projection. */
export async function renderEvidencePng(doc:EvidenceExportDoc):Promise<Buffer>{
  if(active)throw Error('上一张项目长图还在生成中。');
  const data=JSON.stringify(doc);if(Buffer.byteLength(data)>512*1024)throw Error('内容过长，无法完整导出。');
  active=true;
  let win:import('electron').BrowserWindow|undefined, timer:NodeJS.Timeout|undefined;
  try{
    const {app,BrowserWindow,session}=await import('electron');
    if(!app.isReady())throw Error('请在 O 启动后再导出。');
    const isolated=session.fromPartition(sandboxPartition,{cache:false});
    const page='data:text/html;charset=utf-8,'+encodeURIComponent('<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; base-uri \'none\'; form-action \'none\'"><title>O 证据导出</title>');
    isolated.setPermissionCheckHandler(()=>false);isolated.setPermissionRequestHandler((_wc,_p,cb)=>cb(false));
    isolated.webRequest.onBeforeRequest((d,cb)=>cb({cancel:d.url!==page}));
    win=new BrowserWindow({show:false,focusable:false,skipTaskbar:true,width:4,height:4,paintWhenInitiallyHidden:false,
      webPreferences:{session:isolated,nodeIntegration:false,contextIsolation:true,sandbox:true,webSecurity:true,devTools:false,
        webviewTag:false,spellcheck:false,backgroundThrottling:false}});
    win.webContents.setWindowOpenHandler(()=>({action:'deny'}));win.webContents.on('will-navigate',e=>e.preventDefault());
    const target=win.webContents;
    const job=async()=>{
      // Initialise an empty document before executing the drawing function. No
      // session/project page, disk resource, or network URL is loaded.
      await target.loadURL(page);
      const base64:unknown=await target.executeJavaScript('('+drawEvidence.toString()+')('+data+')',false);
      if(typeof base64!=='string'||base64.length<40||base64.length>48*1024*1024)throw Error('长图未能完整生成。');
      const file=Buffer.from(base64,'base64');
      if(file.length<32||file[0]!==137||file.toString('ascii',1,4)!=='PNG'||file.readUInt32BE(16)!==1080||file.readUInt32BE(20)<1)
        throw Error('长图编码失败，没有写入文件。');
      return file;
    };
    return await Promise.race([job(),new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(Error('生成长图超时，未保存。')),55000);})]);
  }finally{if(timer)clearTimeout(timer);if(win&&!win.isDestroyed())win.destroy();active=false;}
}
