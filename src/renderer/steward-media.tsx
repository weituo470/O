import {useEffect,useRef,type ReactNode} from 'react';
import {CHAT_IMAGE_MAX,CHAT_TEXT_MAX, type ChatAttachment, type ChatAttachmentPreview} from '../shared/chat-media';
import './steward-media.css';

export const acceptsChatFiles='.png,.jpg,.jpeg,.webp,.txt,.md,.log,.json,.csv,.tsv,application/json,text/plain,text/markdown,text/csv,image/png,image/jpeg,image/webp';
const isImageFile=(f:File)=>/^(?:image\/png|image\/jpeg|image\/webp)$/.test(f.type)||/\.(?:png|jpe?g|webp)$/i.test(f.name);
export async function readChatAttachment(file:File):Promise<ChatAttachment>{
  let name=file.name.replace(/[\\/<>\p{Cc}\p{Cf}]/gu,'_').trim().slice(0,120);
  if(!name)name='附件';
  if(isImageFile(file)){
    if(!file.size||file.size>18*1024*1024)throw Error(name+'：请添加不超过 18 MB 的图片。');
    let decoded:ImageBitmap;
    try{decoded=await createImageBitmap(file);}catch{throw Error(name+'：无法解码，请检查图片格式。');}
    let thumbnail:string|undefined;
    // Canvas strips metadata and keeps screenshot text sharp by using PNG.
    function raster(n:number){
      const ratio=Math.min(1,n/Math.max(decoded.width,decoded.height)),canvas=document.createElement('canvas');
      canvas.width=Math.max(1,Math.round(decoded.width*ratio));canvas.height=Math.max(1,Math.round(decoded.height*ratio));
      canvas.getContext('2d')!.drawImage(decoded,0,0,canvas.width,canvas.height);
      return canvas.toDataURL('image/png').split(',')[1];
    }
    try{
      if(!decoded.width||!decoded.height)throw Error(name+'：图片尺寸无效。');
      let png=raster(3072);
      if(png.length>CHAT_IMAGE_MAX*4/3)png=raster(2048);
      if(png.length>CHAT_IMAGE_MAX*4/3)png=raster(1400);
      thumbnail=raster(220);
      if(thumbnail.length>56*1024*4/3)thumbnail=raster(150);
      if(thumbnail.length>56*1024*4/3)thumbnail=undefined;
      if(png.length>CHAT_IMAGE_MAX*4/3)throw Error(name+'：图片压缩后仍过大。');
      return {name,kind:'image',png,...(thumbnail?{preview:thumbnail}:{})};
    }finally{decoded.close();}
  }
  if(!/\.(?:txt|md|log|json|csv|tsv)$/i.test(file.name))throw Error(name+'：暂只支持 PNG、JPG、WebP 和 UTF-8 文本。');
  if(!file.size||file.size>CHAT_TEXT_MAX)throw Error(name+'：文本附件最多 24 KB，且不能为空。');
  let text='';
  try{text=new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer());}catch{throw Error(name+'：请另存为 UTF-8 再添加。');}
  if(!text.trim()||text.includes('\u0000'))throw Error(name+'：不是可读取的 UTF-8 文本。');
  return {name,kind:'text',text};
}
export const pngSource=(value:string)=>'data:image/png;base64,'+value;
export type DraftChatAttachment=ChatAttachment & {draftKey:string};
export type ChatPhoto={name:string;src:string;draftKey?:string};
export function ClipIcon(){return <svg viewBox="0 0 24 24" width="19" height="19" fill="none" aria-hidden="true"><path d="M7.5 13.5 13.8 7a2.4 2.4 0 0 1 3.4 3.4l-7.6 7.7a4 4 0 0 1-5.7-5.7l7.5-7.6a5.5 5.5 0 0 1 7.8 7.8l-6.9 6.9" stroke="currentColor" strokeWidth="1.55" strokeLinecap="round"/></svg>;}
export function ChatMediaList({items,remove,open,locked=false}:{items:readonly (DraftChatAttachment|ChatAttachmentPreview)[];
  remove?:(key:string)=>void;open:(photo:ChatPhoto)=>void;locked?:boolean}){
  if(!items.length)return null;
  return <ul className="steward-media-list" aria-label={remove?'待发送附件':'已发送附件'}>
    {items.map((a,i)=>{
      const png=a.kind==='image'&&'png' in a?a.png:undefined;
      const thumb=a.kind==='image'?(a.preview??png):undefined;
      const useful=typeof thumb==='string'&&/^[A-Za-z0-9+/]+={0,2}$/u.test(thumb);
      const draftKey='draftKey' in a?a.draftKey:undefined;
      return <li key={draftKey??i+':'+a.name}>
        {useful&&thumb?<button className="steward-media-thumb" type="button" title={a.name} aria-label={'查看图片 '+a.name}
          onClick={()=>open({name:a.name,src:pngSource(png??thumb),draftKey})}><img alt="" src={pngSource(thumb)}/></button>:
          <span className="steward-media-kind">{a.kind==='image'?'图片':'文本'}</span>}
        <span className="steward-media-label" title={a.name}>{a.name}</span>
        {remove&&draftKey&&<button type="button" className="steward-media-remove" disabled={locked}
          onClick={()=>remove(draftKey)} title={locked?'这条消息正在发送':'从待发送附件移除'} aria-label={'移除 '+a.name}>
          <svg viewBox="0 0 20 20" width="16" height="16" fill="none" aria-hidden="true"><path d="m5 5 10 10m0-10L5 15" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round"/></svg>
        </button>}
      </li>;
    })}
  </ul>;
}
export function ChatImagePreview({photo,close,remove}:{photo:ChatPhoto;close:()=>void;remove?:()=>void}){
  const ref=useRef<HTMLDialogElement>(null);
  useEffect(()=>{const el=ref.current;el?.showModal();return()=>el?.close();},[]);
  return <dialog className="steward-lightbox" ref={ref} onCancel={e=>{e.preventDefault();e.stopPropagation();close();}}
    onKeyDown={e=>{if(e.key==='Escape')e.stopPropagation();}} aria-label={'图片预览：'+photo.name}>
    <header><div><strong>{photo.name}</strong><small>{photo.draftKey?'待发送图片':'已发送 · 历史缩略图'}</small></div>
      <div className="steward-lightbox-actions">{remove&&<button type="button" onClick={remove}>移除此图</button>}<button type="button" onClick={close}>关闭</button></div></header>
    <img alt={photo.name} src={photo.src}/>
  </dialog>;
}

// No raw HTML, remote images or executable links. React renders all user/model text as data.
export function ReplyText({text,copy}:{text:string;copy:(s:string)=>void}){
  const rows=text.split(/\r?\n/),out:ReactNode[]=[];
  const inline=(x:string)=>x.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`)/u).map((p,i)=>p.startsWith('**')&&p.endsWith('**')?<strong key={i}>{p.slice(2,-2)}</strong>:
    p.startsWith('`')&&p.endsWith('`')&&p.length>2?<code key={i}>{p.slice(1,-1)}</code>:p);
  for(let i=0;i<rows.length;){
    const line=rows[i],k=i,code=/^```([\w+#.-]{0,18})\s*$/.exec(line);
    if(code){
      i++;const pieces:string[]=[];
      while(i<rows.length&&!/^```\s*$/.test(rows[i]))pieces.push(rows[i++]);
      if(i<rows.length)i++;
      const block=pieces.join('\n');
      out.push(<div className="steward-code" key={k}><header><span>{code[1]||'代码'}</span>
        <button type="button" onClick={()=>copy(block)}>复制代码</button></header><pre><code>{block}</code></pre></div>);continue;
    }
    if(/^\s*[-*+]\s+/.test(line)||/^\s*\d+[.)]\s+/.test(line)){
      const numbered=/^\s*\d+[.)]\s+/.test(line),p=numbered?/^\s*\d+[.)]\s+/:/^\s*[-*+]\s+/,items:ReactNode[]=[];
      while(i<rows.length&&p.test(rows[i])){items.push(<li key={i}>{inline(rows[i].replace(p,''))}</li>);i++;}
      out.push(numbered?<ol key={k}>{items}</ol>:<ul key={k}>{items}</ul>);continue;
    }
    const title=/^#{1,4}\s+(.+)/.exec(line);
    if(title){out.push(<h3 key={k}>{inline(title[1])}</h3>);i++;continue;}
    if(!line.trim()){i++;continue;}
    const buffer=[line];i++;
    while(i<rows.length&&rows[i].trim()&&!/^\s*(?:```|#{1,4}\s|[-*+]\s|\d+[.)]\s)/.test(rows[i]))buffer.push(rows[i++]);
    out.push(<p key={k}>{buffer.map((s,n)=><span key={n}>{n>0?'\n':''}{inline(s)}</span>)}</p>);
  }
  return <div className="steward-rich">{out}</div>;
}
