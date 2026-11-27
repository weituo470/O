import type {FileHandle} from 'node:fs/promises';
import {constants as z, createZstdDecompress} from 'node:zlib';

export type ZstdAnchor={p:number;b:number};
type Page={body:Buffer;after:ZstdAnchor;skip:boolean;loss:boolean};
type Options={targetBytes?:number;maxLineBytes?:number;key?:string};
type Decoder=ReturnType<typeof createZstdDecompress>;
const MiB=1024*1024, maxFrameBytes=8*1024*MiB;
const empty=Buffer.alloc(0);
type State={key:string;p:number;b:number;next:number;bytes:Buffer;at:number;decoder?:Decoder;
 ending:boolean;out:number;page:Buffer;pageAt:number;busy:boolean;last?:{tag:string;result:Page};timer?:ReturnType<typeof setTimeout>};
let hot:State|undefined;
function drop(s:State){
 clearTimeout(s.timer);if(hot===s)hot=undefined;s.decoder?.destroy();s.decoder=undefined;s.page=s.bytes=empty;s.last=undefined;
}
const same=(a:ZstdAnchor,s:State)=>a.p===s.p&&a.b===s.b;
const check=(ok:()=>boolean)=>{if(!ok())throw Error('会话读取授权已变化');};
async function identity(fd:FileHandle,size:number,stamp:string,ok:()=>boolean){
 check(ok);
 const s=await fd.stat({bigint:true});
 if(!s.isFile()||s.nlink!==1n||Number(s.size)!==size||[s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs].join(':')!==stamp)throw Error('会话文件已改变');
 check(ok);
}
function start(key:string,p:number):State{return {key,p,b:0,next:p,bytes:empty,at:0,ending:false,out:0,page:empty,pageAt:0,busy:false};}
async function take(s:State,fd:FileHandle,size:number,at:number,n:number,ok:()=>boolean):Promise<Buffer>{
 if(at<0||n<0||at+n>size)throw Error('压缩帧不完整');
 if(at<s.pageAt||at+n>s.pageAt+s.page.length){
   check(ok);const b=Buffer.allocUnsafe(Math.min(size-at,Math.max(n,256*1024)));let pos=0;
   while(pos<b.length){check(ok);const r=await fd.read(b,pos,b.length-pos,at+pos);if(!r.bytesRead)throw Error('读取时文件已变化');pos+=r.bytesRead;}
   check(ok);s.page=b;s.pageAt=at;
 }
 return s.page.subarray(at-s.pageAt,at-s.pageAt+n);
}
// Pass one complete Zstandard block per write. Its decoded length is at most 128 KiB,
// including RLE and high-ratio compressed blocks. Do not feed an arbitrary compressed
// byte window: a few KiB of RLE data can represent hundreds of MiB of plaintext.
async function feed(d:Decoder,input:Buffer,last:boolean){
 return new Promise<Buffer>((resolve,reject)=>{
   const chunks:Buffer[]=[];let size=0,done=false;
   const clean=()=>{d.off('error',fail);d.off('data',output);d.off('end',end);};
   const fail=()=>{if(done)return;done=true;clean();reject(Error('压缩帧损坏、使用外部字典或解压窗口超过上限'));};
   const end=()=>{if(done)return;done=true;clean();resolve(chunks.length===1?chunks[0]:Buffer.concat(chunks,size));};
   const output=(chunk:Buffer)=>{size+=chunk.length;if(size>512*1024){d.destroy();fail();return;}chunks.push(chunk);};
   d.once('error',fail);d.on('data',output);
   try{if(last){d.once('end',end);d.end(input);}else d.write(input,(err?:Error|null)=>{if(err)fail();else end();});}catch{fail();}
 });
}
function ahead(s:State){
 if(s.at===s.bytes.length&&s.ending){
   s.decoder?.destroy();s.decoder=undefined;s.p=s.next;s.b=0;s.ending=false;s.bytes=empty;s.at=s.out=0;
 }
}
async function fill(s:State,fd:FileHandle,size:number,ok:()=>boolean):Promise<boolean>{
 let blank=0;
 while(s.at===s.bytes.length){
   ahead(s);if(s.p===size)return false;check(ok);
   if(++blank>65536)throw Error('连续空压缩块过多');
   let header:Buffer=empty;
   if(!s.decoder){
     const magic=(await take(s,fd,size,s.p,4,ok)).readUInt32LE(0);
     if((magic>>>4)===0x184d2a5){
       const end=s.p+8+(await take(s,fd,size,s.p+4,4,ok)).readUInt32LE(0);
       if(end>size)throw Error('可忽略压缩帧截断');s.p=s.next=end;s.b=0;continue;
     }
     if(magic!==0xfd2fb528)throw Error('压缩帧格式无效');
     const flag=(await take(s,fd,size,s.p+4,1,ok))[0],one=(flag>>>5)&1;
     if(flag&8)throw Error('未知压缩帧描述');
     const h=5+(one?0:1)+[0,1,2,4][flag&3]+(flag>>>6===0?one:[0,2,4,8][flag>>>6]);
     header=await take(s,fd,size,s.p,h,ok);s.next=s.p+h;
     s.decoder=createZstdDecompress({chunkSize:128*1024,params:{[z.ZSTD_d_windowLogMax]:27}});
     // Always leave an error listener installed, even while retiring a cancelled decoder.
     s.decoder.on('error',()=>{});
   }
   const at=s.next,h=(await take(s,fd,size,at,3,ok)).readUIntLE(0,3),end=!!(h&1),type=(h>>>1)&3,sz=h>>>3;
   if(type===3||sz>128*1024)throw Error('无效压缩块长度');
   // Read the descriptor again on the last block; the offset is stable even when the
   // validated file handle is freshly opened for a resumed slice.
   const checksum=end&&((await take(s,fd,size,s.p+4,1,ok))[0]&4)?4:0;
   const count=3+(type===1?1:sz)+checksum;
   const data=await take(s,fd,size,at,count,ok);s.next=at+count;
   check(ok);const output=await feed(s.decoder!,header.length?Buffer.concat([header,data]):data,end);check(ok);
   s.out+=output.length;if(s.out>maxFrameBytes)throw Error('单帧展开量超过八吉字节上限');
   s.bytes=output;s.at=0;s.ending=end;
 }
 return true;
}
function advance(s:State,n:number){s.at+=n;s.b+=n;ahead(s);}

/** Full-frame trust belongs to the caller's verify pass. This projection never opens
 * its own file: caller checks the path/root and passes the open, fingerprinted handle.
 * Fast path retains one native decoder on heap, no file handle and no disk plaintext.
 * On restart reopen at frame start, replay only to b and then resume streaming. */
export async function readZstdWindow(fd:FileHandle,size:number,a:ZstdAnchor,dropping:boolean,ok:()=>boolean,stamp:string,opts:Options={}):Promise<Page>{
 const target=opts.targetBytes??512*1024,maxLine=opts.maxLineBytes??8*MiB;
 if(!Number.isSafeInteger(target)||target<1||target>4*MiB||!Number.isSafeInteger(maxLine)||maxLine<1||maxLine>16*MiB||
   !Number.isSafeInteger(a.p)||a.p<0||a.p>size||!Number.isSafeInteger(a.b)||a.b<0||a.b>maxFrameBytes)throw Error('无效的压缩读取断点');
 const key=stamp+':'+(opts.key??''),tag=[a.p,a.b,+dropping,target,maxLine].join(':');
 let s=hot?.key===key&&!hot.busy?hot:undefined;
 try{await identity(fd,size,stamp,ok);}catch(e){if(s&&!s.busy)drop(s);throw e;}
 // identity() yielded: never take an in-flight stream from another asynchronous call.
 if(s?.busy||s&&s!==hot)s=undefined;
 if(s?.last?.tag===tag)return s.last.result;
 if(!s||!same(a,s)){
   if(hot&&!hot.busy)drop(hot);s=start(key,a.p);hot=s;
 }
 const ctx=s;clearTimeout(ctx.timer);ctx.busy=true;
 try{
   // A cold resume replays at most ONE frame. Sequential windows reuse the live
   // decoding state above, so processing a giant frame stays linear per pass.
   while(!same(a,ctx)){
     if(ctx.p!==a.p||ctx.b>a.b||!await fill(ctx,fd,size,ok)||ctx.p!==a.p)throw Error('压缩断点与会话不符');
     advance(ctx,Math.min(a.b-ctx.b,ctx.bytes.length-ctx.at));
   }
   const pieces:Buffer[]=[];let returned=0,lineStart=0,lineLen=0,spent=0,loss=false,skip=dropping;
   while(await fill(ctx,fd,size,ok)){
     const bytes=ctx.bytes,at=ctx.at,nl=bytes.indexOf(10,at);
     const n=(nl===-1?bytes.length:nl+1)-at,complete=nl!==-1;
     spent+=n;
     if(!skip){
       lineLen+=n;
       if(lineLen>maxLine){pieces.length=lineStart;skip=loss=true;}
       else pieces.push(bytes.subarray(at,at+n));
     }
     advance(ctx,n);
     if(complete){
       if(!skip)returned+=lineLen;
       skip=false;lineStart=pieces.length;lineLen=0;
     }
     if((complete&&returned>=target)||(skip&&spent>=target))break;
   }
   await identity(fd,size,stamp,ok);
   const result={body:Buffer.concat(pieces),after:{p:ctx.p,b:ctx.b},skip,loss};
   ctx.last={tag,result};ctx.busy=false;
   if(hot!==ctx)drop(ctx);
   else{ctx.timer=setTimeout(()=>{if(!ctx.busy)drop(ctx);},60000);ctx.timer.unref();}
   return result;
 }catch(e){drop(ctx);throw e;}
}
