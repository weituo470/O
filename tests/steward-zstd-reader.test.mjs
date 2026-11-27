import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync,realpathSync,appendFileSync,openSync,closeSync,writeSync} from 'node:fs';
import {open} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,relative,isAbsolute,sep} from 'node:path';
import {createHash,randomBytes} from 'node:crypto';
import {zstdCompressSync} from 'node:zlib';
import {readZstdWindow as page} from '../dist/desktop/main/steward-zstd-reader.mjs';
const MiB=1024**2, mark=b=>createHash('sha256').update(b).digest('hex');
async function setup(t,parts){
 const tmp=realpathSync(tmpdir()),base=mkdtempSync(join(tmp,'all-zstd-stream-')),path=join(base,'safe.zst');
 const f=openSync(path,'wx');try{for(const p of parts){let n=0;while(n<p.length)n+=writeSync(f,p,n,p.length-n);}}finally{closeSync(f);}
 const fd=await open(path,'r');t.after(async()=>{await fd.close();const r=relative(tmp,realpathSync(base));assert.ok(!isAbsolute(r)&&!r.includes(sep)&&r.startsWith('all-zstd-stream-'));rmSync(base,{recursive:true,force:true});});
 const s=await fd.stat({bigint:true}),stamp=[s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs].join(':'),size=Number(s.size);
 const counted={bytes:0,stat:(...args)=>fd.stat(...args),async read(...args){const r=await fd.read(...args);this.bytes+=r.bytesRead;return r;}};
 return {size,path,stamp,counted,read:(a={p:0,b:0},skip=false,opt={},ok=()=>true)=>page(counted,size,a,skip,ok,stamp,opt)};
}
test('one GIANT Zstd frame (over 32 MiB compressed and decoded): every line, linear physical reads, cold restart in the same frame, bounded pages',async t=>{
 // Create ONE actual compressed frame containing many self-contained lines with
 // non-repeating bytes so neither its encoded nor its decoded size slips below 32 MiB.
 const raw=Buffer.alloc(46*MiB);const one=48*1024;
 for(let at=0;at<raw.length;at+=one){const end=Math.min(raw.length,at+one);const n=end-at-1; const s=randomBytes(Math.ceil(n*3/4)).toString('base64').slice(0,n);raw.write(s,at,n,'ascii');raw[end-1]=10;}
 const frame=zstdCompressSync(raw);assert.ok(frame.length>32*MiB);
 const f=await setup(t,[frame]),hash=createHash('sha256');const start=Date.now();let a={p:0,b:0},windows=0,bytes=0,key='job-A';
 while(a.p<f.size){if(windows===25)key='resumed-process'; // a new decoder: replay from frame start, not all earlier frames
  const q=await f.read(a,false,{key,targetBytes:256*1024});
  assert.equal(q.loss,false);assert.equal(q.skip,false);assert.ok(q.body.length<=256*1024+one);
  assert.equal(q.body.at(-1),10);assert.ok(q.after.p>a.p||q.after.b>a.b);hash.update(q.body);bytes+=q.body.length;
  if(windows===31){const before=f.counted.bytes;const retry=await f.read(a,false,{key,targetBytes:256*1024});assert.deepEqual(retry.after,q.after);assert.equal(f.counted.bytes,before);}
  a=q.after;windows++;assert.ok(windows<300);}
 assert.equal(hash.digest('hex'),mark(raw));assert.equal(bytes,raw.length);
 assert.ok(f.counted.bytes<frame.length*2,'quadratic replay is not acceptable: '+f.counted.bytes);
 t.diagnostic('single giant frame '+Math.round(frame.length/MiB)+' MiB -> '+bytes/MiB+' MiB; '+windows+' slices; '+Math.round(f.counted.bytes/MiB)+' MiB physically read incl. one restart; '+(Date.now()-start)+' ms');
});
test('several frames and a skippable frame, record & UTF-8 char spanning a frame, plus EOF without LF',async t=>{
 const raw=Buffer.from('开头\n中间的鹧鸪\n末尾');const split=raw.indexOf(Buffer.from('鹧'))+1;
 const skip=Buffer.alloc(12);skip.writeUInt32LE(0x184d2a50,0);skip.writeUInt32LE(4,4);
 const f=await setup(t,[skip,zstdCompressSync(raw.subarray(0,split)),skip,zstdCompressSync(raw.subarray(split)),zstdCompressSync(Buffer.alloc(0))]);
 let a={p:0,b:0};const out=[];for(let n=0;a.p<f.size;n++){assert.ok(n<8);const q=await f.read(a,false,{targetBytes:2});assert.ok(q.after.p>a.p||q.after.b>a.b);out.push(q.body);a=q.after;}
 assert.deepEqual(Buffer.concat(out),raw);
});
test('bounded overlong line, permission revocation, changed inode/size fingerprint and truncated zstd data fail closed',async t=>{
 const f=await setup(t,[zstdCompressSync(Buffer.from('a\n'+'b'.repeat(4096)+'\nvalid\n'))]);const q=await f.read(undefined,false,{targetBytes:8,maxLineBytes:32});assert.equal(q.loss,true);assert.ok(!q.body.includes('bbbb'));
 await assert.rejects(f.read(undefined,false,{},()=>false),/授权/);appendFileSync(f.path,'x');
 await assert.rejects(f.read(q.after,q.skip),/改变/);
 const part=zstdCompressSync(Buffer.from('one\ntwo\n'));const broken=await setup(t,[part.subarray(0,-1)]);
 await assert.rejects(broken.read(),/帧|不完整/);
});
