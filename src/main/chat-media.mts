import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {CHAT_FILES_MAX,CHAT_IMAGE_MAX,CHAT_IMAGES_TOTAL,CHAT_TEXT_MAX,CHAT_TEXT_TOTAL,type ChatAttachmentPreview} from '../shared/chat-media.js';

export type ChatMedia={view:ChatAttachmentPreview;png?:Buffer;text?:string};
const signature=Buffer.from([137,80,78,71,13,10,26,10]);
export function boundedPng(value:unknown,maxBytes:number,maxEdge:number){
  if(typeof value!=='string'||value.length<44||value.length>Math.ceil(maxBytes/3)*4||value.length%4!==0||
    !/^[A-Za-z0-9+/]+={0,2}$/u.test(value))throw Error('图片格式无效或过大。');
  const bytes=Buffer.from(value,'base64');
  if(bytes.length<33||bytes.length>maxBytes||!bytes.subarray(0,8).equals(signature)||bytes.readUInt32BE(8)!==13||bytes.toString('ascii',12,16)!=='IHDR')
    throw Error('无法识别图片，请重新添加。');
  const w=bytes.readUInt32BE(16),h=bytes.readUInt32BE(20);
  if(!w||!h||w>maxEdge||h>maxEdge)throw Error('图片分辨率过大，请缩小后再发送。');
  return bytes;
}
export function decodeChatMedia(input:unknown):ChatMedia[]{
  if(input===undefined)return [];
  if(!Array.isArray(input)||input.length>CHAT_FILES_MAX)throw Error('一条消息最多带 4 个附件。');
  let totalImage=0,totalText=0;
  return input.map(v=>{
    if(!v||typeof v!=='object'||typeof v.name!=='string'||!/^[^\\/<>\p{Cc}\p{Cf}]{1,120}$/u.test(v.name))
      throw Error('附件名称无效。');
    if(v.kind==='image'){
      const png=boundedPng(v.png,CHAT_IMAGE_MAX,3072);
      totalImage+=png.length;if(totalImage>CHAT_IMAGES_TOTAL)throw Error('图片附件合计不能超过 16 MB。');
      if(v.preview!==undefined)boundedPng(v.preview,56*1024,256);
      return {view:{name:v.name,kind:'image',...(typeof v.preview==='string'?{preview:v.preview}:{})},png};
    }
    if(v.kind==='text'&&typeof v.text==='string'&&v.text.trim()&&!v.text.includes('\u0000')){
      const n=Buffer.byteLength(v.text,'utf8');totalText+=n;
      if(n>CHAT_TEXT_MAX||totalText>CHAT_TEXT_TOTAL)throw Error('文本附件大小超限。');
      return {view:{name:v.name,kind:'text'},text:v.text};
    }
    throw Error('仅支持图片或非空 UTF-8 文本附件。');
  });
}
export async function materializeChatImages(dir:string,media:readonly ChatMedia[]){
  const out:string[]=[];
  for(const m of media)if(m.png){
    const filename='attachment-'+(out.length+1)+'.png';
    await writeFile(join(dir,filename),m.png,{flag:'wx',mode:0o600});out.push(filename);
  }
  return out;
}
