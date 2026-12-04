import { Fragment, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { STEWARD_SHORTCUT, isStewardEffort,PROVIDER_NAMES,metadataOnly } from '../shared/desktop';
import type { PersonCard, PersonCardEdit, StewardProfile, StewardState, StewardOrigin, StewardModelState, StewardEffort } from '../shared/desktop';
import './steward.css';
import { StewardNotebook } from './steward-notebook';
import { StewardOpenLoops } from './steward-open-loops';
import {InlineAction,type InlineTurn,type DesktopReceipt} from './steward-inline-action';
import { StewardBroadcast } from './steward-broadcast';
import { extractBroadcast,type BroadcastView } from '../shared/broadcast';
import {parseAnySessionTopicQuery} from '../shared/session-topic';
import { PersonCardView } from './person-card';
import { ProjectTimelineCard } from './project-timeline';
import type { TimelineCommand } from '../shared/project-timeline';
import { StewardApiSettings } from './steward-api-settings';
import { API_NAMES } from '../shared/steward-api';
import { StewardDispatch, type DispatchDraft } from './steward-dispatch';
import { dispatchIntent } from '../shared/delegation';
import type {GrokSetupView,GrokSetupOp} from '../shared/grok-provision';
import {CHAT_FILES_MAX,CHAT_IMAGES_TOTAL,CHAT_TEXT_TOTAL,type ChatAttachment} from '../shared/chat-media';
import {acceptsChatFiles,ChatImagePreview,ChatMediaList,ClipIcon,readChatAttachment,ReplyText,
  type ChatPhoto,type DraftChatAttachment} from './steward-media';

function statusText(error: unknown) {
  const s=error instanceof Error?error.message:String(error);
  return s.replace(/^Error invoking remote method '[^']+': (?:Error: )?/,'').slice(0,180);
}
const effortNames:Record<StewardEffort,string>={none:'关闭',minimal:'极低',low:'低',medium:'中',high:'高',xhigh:'很高',max:'最大',ultra:'极致'};
function modelOption(model:StewardModelState,id:string|null) {
  return model.options.find(o=>o.id===(id||model.defaultModel));
}
function retired(model:StewardModelState) {
  return !!model.selected&&!modelOption(model,model.selected);
}
function modelLabel(model:StewardModelState) {
  if(retired(model))return model.options.length?'旧型号不再可选':'已保存型号待核对';
  return model.selected??(model.defaultModel?'自动 · '+model.defaultModel:'自动 · 由 Codex 选择');
}
function effortLabel(model:StewardModelState) {
  if(retired(model))return '请重新选择';
  const opt=modelOption(model,model.selected);
  if(model.effort)return opt?.efforts?.includes(model.effort)?'思考：'+effortNames[model.effort]:'思考强度待重选';
  return opt?.defaultEffort?'思考：默认（'+effortNames[opt.defaultEffort]+'）':'思考：模型默认';
}
function responseSource(origin?:StewardOrigin) {
  if(!origin)return '历史回复 · 来源未记录';
  if(origin.kind==='local')return origin.modelPlanningFailed?'模型规划未完成 · 本机结果':'本机回答 · 未调用模型';
  if(origin.kind==='api')return API_NAMES[origin.provider]+' API · 请求 '+origin.requested+
    (origin.reported?' · 接口回报 '+origin.reported:' · 接口未回报模型')+
    (origin.requestedEffort?' · 思考：'+effortNames[origin.requestedEffort]:'');
  const source=origin.reported?'Codex 回报 · '+origin.reported+
    (origin.requested&&origin.requested!==origin.reported?'（请求：'+origin.requested+'）':''):
    origin.requested?'请求 '+origin.requested+' · 无模型回报':'Codex 订阅 · 具体模型未回报';
  return origin.requestedEffort?source+' · 请求思考强度：'+effortNames[origin.requestedEffort]+'（'+origin.requestedEffort+'）':source;
}
export function StewardPanel({embedded=false,visible=true,onCollapse}:{embedded?:boolean;visible?:boolean;onCollapse?:()=>void}) {
  const [dispatchDraft,setDispatchDraft]=useState<DispatchDraft|null>(null);
  const [broadcastOpen,setBroadcastOpen]=useState(false),[broadcast,setBroadcast]=useState<BroadcastView|null>(null);
  const [contactMode,setContactMode]=useState(false),[metaTool,setMetaTool]=useState<'codex'|'grokbot'|'dsh'>('codex');
  const metaLabel=metaTool==='codex'?'Codex · META / O':metaTool==='dsh'?'DSH · META / O':'Grok Bot · META';
  const broadcastSource=useRef<{id:string;text:string}|null>(null);
  const [files,setFiles]=useState<DraftChatAttachment[]>([]),[attaching,setAttaching]=useState(false),[dragging,setDragging]=useState(false);
  const [photo,setPhoto]=useState<ChatPhoto|null>(null),[away,setAway]=useState(false);
  const [copied,setCopied]=useState<number|null>(null),[stopSent,setStopSent]=useState(false);
  const fileInput=useRef<HTMLInputElement>(null),loadingFiles=useRef(false),copyTimer=useRef<ReturnType<typeof setTimeout>|null>(null);
  const draftFiles=useRef<DraftChatAttachment[]>([]),fileBatch=useRef(0);
  const [state,setState]=useState<StewardState|null>(null);
  const [draft,setDraft]=useState('');
  const [notebook,setNotebook]=useState(false);
  const [openLoops,setOpenLoops]=useState(false);
  const [loopCount,setLoopCount]=useState(0);
  const loopsTrigger=useRef<HTMLButtonElement>(null);
  const leaveLoops=()=>{setOpenLoops(false);requestAnimationFrame(()=>loopsTrigger.current?.focus({preventScroll:true}));};
  const [answering,setAnswering]=useState<number|null>(null),[answer,setAnswer]=useState('');
  // Separate ordinary chat from the local answer, bound to a specific, still-open question.
  // A card arriving from the other window (or a background scan) cannot reinterpret a chat draft.
  const [portraitComposer,setPortraitComposer]=useState<number|null>(null);
  const [portraitDraft,setPortraitDraft]=useState<{id:number;text:string}|null>(null);
  const [busy,busySet]=useState(false);
  const sending=useRef<{token:string;draft:string;acknowledged:boolean}|null>(null);
  const [action,setAction]=useState(false);
  const [notice,setNotice]=useState('');
  const [inline,setInline]=useState<InlineTurn[]>([]);
  const [routing,setRouting]=useState('');
  const activeInline=useRef(new Set<string>());
  const textTarget=useRef<string|null>(null);
  const moreTools=useRef<HTMLDetailsElement>(null);
  function closeTools(){if(moreTools.current)moreTools.current.open=false;}
  function updateInline(key:string,patch:Partial<InlineTurn>){setInline(rows=>rows.map(x=>x.key===key?{...x,...patch}:x));}
  async function desktopStep(row:InlineTurn,op:'confirm'|'cancel'|'recheck'){
    if(activeInline.current.has(row.key)||!row.receipt)return;
    activeInline.current.add(row.key);updateInline(row.key,{working:true,error:undefined});
    try{
      const receipt=await window.allDesktop!.desktopTask({op,id:row.receipt.id});
      if(receipt.id!==row.receipt.id)throw Error('未能核对本条任务的回执。');
      updateInline(row.key,{receipt,working:false});
    }catch(e){updateInline(row.key,{working:false,error:statusText(e),receipt:undefined});}
    finally{activeInline.current.delete(row.key);}
  }
  const passiveChecks=useRef(new Map<string,number>());
  useEffect(()=>{
    if(!visible)return;
    const row=inline.at(-1);
    if(!row?.receipt||row.working||row.receipt.state!=='waiting'||(passiveChecks.current.get(row.key)??0)>=5)return;
    const timer=setTimeout(()=>{
      if(document.visibilityState==='hidden')return;
      passiveChecks.current.set(row.key,(passiveChecks.current.get(row.key)??0)+1);void desktopStep(row,'recheck');
    },4000);
    return ()=>clearTimeout(timer);
  },[visible,inline]);
  const [grokSetup,setGrokSetup]=useState<GrokSetupView|null>(null);
  async function checkGrokSetup(op:GrokSetupOp){
    if(lock.current||pending||!state||state.demo)return;lock.current=true;setAction(true);
    try{setGrokSetup(await window.allDesktop!.grokSetup(op));}catch(e){setGrokSetup({state:'blocked',note:statusText(e)});}
    finally{lock.current=false;setAction(false);}
  }
  useEffect(()=>{
    if(!visible||!contactMode||metaTool!=='grokbot'||grokSetup?.state!=='waiting')return;
    let live=true,working=false,n=0;
    const timer=setInterval(async()=>{if(++n>=20)clearInterval(timer);if(working||lock.current)return;working=true;
      try{const r=await window.allDesktop!.grokSetup('status');if(live)setGrokSetup(r);}catch{}finally{working=false;}
    },3000);return ()=>{live=false;clearInterval(timer);};
  },[visible,contactMode,metaTool,grokSetup?.state]);
  const [showReports,setShowReports]=useState(false);
  const reportsTrigger=useRef<HTMLButtonElement>(null);
  const [nameDraft,setNameDraft]=useState<string|null>(null);
  const [card,setCard]=useState<PersonCard|null>(null);
  const editingProfile=card!==null;
  // null = editor closed; '' = automatic. Editing never alters the chat draft.
  const [modelDraft,setModelDraft]=useState<string|null>(null);
  const [editingApi,setEditingApi]=useState(false);
  const activeApi=state?.api?.connections.find(p=>p.id===state.api?.active);
  const [effortDraft,setEffortDraft]=useState<StewardEffort|null>(null);
  const [modelReview,setModelReview]=useState('');
  const [modelError,setModelError]=useState('');
  const modelButton=useRef<HTMLButtonElement>(null);
  const modelSelect=useRef<HTMLSelectElement>(null);
  const input=useRef<HTMLTextAreaElement>(null);
  const nameInput=useRef<HTMLInputElement>(null);
  const renameButton=useRef<HTMLButtonElement>(null);
  const profileButton=useRef<HTMLButtonElement>(null);
  const conversation=useRef<HTMLElement>(null);
  const followingConversation=useRef(true);
  const lock=useRef(false);
  function hide(){ void window.allDesktop?.steward({op:'hide'}).catch(()=>{}); }
  useEffect(()=>{
    const b=window.allDesktop!;
    let mounted=true,seq=0;
    const sync=()=>{const at=++seq;void b.steward({op:editingProfile?'person-card':'state'}).then(p=>{
      if(mounted && at===seq && 'messages' in p){setState(p);if(editingProfile&&p.personCard)setCard(p.personCard);}
    },e=>{if(mounted && at===seq)setNotice(statusText(e));});};
    const changed=b.onStewardChanged(sync);
    const off=embedded?()=>{}:b.onStewardFocus(()=>input.current?.focus());
    const escape=(event:KeyboardEvent)=>{if(!editingProfile&&event.key==='Escape'&&!event.defaultPrevented&&!event.isComposing){event.preventDefault();hide();}};
    if(!embedded)window.addEventListener('keydown',escape);
    sync();
    return ()=>{mounted=false;changed();off();window.removeEventListener('keydown',escape);};
  },[embedded,editingProfile]);
  useEffect(()=>{ if(visible)input.current?.focus({preventScroll:true}); },[visible]);
  useEffect(()=>{
    if(!visible||openLoops||state?.demo!==false||!window.allDesktop?.openLoopCount)return;
    let live=true,polling=false;
    const read=async()=>{if(polling)return;polling=true;
      try{const n=await window.allDesktop!.openLoopCount!();if(live)setLoopCount(n);}
      catch{if(live)setLoopCount(0);}finally{polling=false;}};
    void read();const timer=setInterval(()=>{if(document.visibilityState==='visible')void read();},30000);
    return ()=>{live=false;clearInterval(timer);};
  },[visible,openLoops,state?.demo]);
  useEffect(()=>{
    if(visible && followingConversation.current && conversation.current)conversation.current.scrollTop=conversation.current.scrollHeight;
  },[visible,state?.messages.at(-1)?.id,busy,state?.pending,inline,routing]);
  useEffect(()=>()=>{if(copyTimer.current)clearTimeout(copyTimer.current);},[]);
  useEffect(()=>{
    const request=sending.current;
    if(!request||request.acknowledged||!state?.messages.some(m=>m.sendToken===request.token))return;
    request.acknowledged=true;
    setDraft(d=>d===request.draft?'':d);
  },[state?.messages]);
  const editing=nameDraft!==null;
  useEffect(()=>{ if(editing){nameInput.current?.focus();nameInput.current?.select();} },[editing]);
  const editingModel=modelDraft!==null;
  const draftOption=state?.model?modelOption(state.model,modelDraft):undefined;
  const draftInvalid=(!!modelDraft&&!draftOption)||(!!effortDraft&&!draftOption?.efforts?.includes(effortDraft));
  useEffect(()=>{if(editingModel)modelSelect.current?.focus({preventScroll:true});},[editingModel]);
  const nickname=state?.nickname??'O';
  const pending=busy||!!state?.pending;
  // Ask in the existing conversation while idle; do not summon a window or seize the chat draft.
  useEffect(()=>{
    if(!visible||broadcastOpen||contactMode||openLoops||notebook||editing||editingProfile||editingModel||dispatchDraft||draft||files.length||pending||action||!state?.learning.enabled||!state.askEnabled)return;
    let active=true;
    const check=()=>{if(document.visibilityState!=='hidden')void window.allDesktop!.steward({op:'next-inquiry'}).then(r=>{
      if(active&&'messages' in r)setState(r);
    }).catch(()=>{});};
    const timer=setTimeout(check,600),repeat=setInterval(check,60000);
    document.addEventListener('visibilitychange',check);
    return ()=>{active=false;clearTimeout(timer);clearInterval(repeat);document.removeEventListener('visibilitychange',check);};
  },[visible,broadcastOpen,contactMode,openLoops,notebook,editing,editingProfile,editingModel,dispatchDraft,draft,files.length,pending,action,state?.learning.enabled,state?.askEnabled,state?.learning.unread,state?.learning.total,state?.registry.projects,state?.memory.pending,state?.memory.confirmed]);
  const inquiry=state?.askEnabled&&state.learning.enabled&&
    (!state.learning.unread||state.inquiry?.mode==='portrait')?state.inquiry:null;
  const portrait=inquiry?.mode==='portrait'&&state?.portraitTask?.active?inquiry:null;
  const portraitAnswer=!!portrait&&portraitComposer===portrait.id;
  const staleAnswer=portraitComposer!==null&&!portraitAnswer&&portraitDraft?.id===portraitComposer&&!!portraitDraft.text;
  const localComposer=portraitAnswer||staleAnswer;
  const composeValue=localComposer?(portraitDraft?.id===portraitComposer?portraitDraft.text:''):draft;
  const canAttach=!!state&&!state.demo&&!localComposer&&!contactMode&&!editingModel&&!pending&&!action;
  function bottom(){followingConversation.current=true;setAway(false);if(conversation.current)conversation.current.scrollTop=conversation.current.scrollHeight;}
  function replaceFiles(next:DraftChatAttachment[]){draftFiles.current=next;setFiles(next);}
  function removedFocus(){requestAnimationFrame(()=>input.current?.focus({preventScroll:true}));}
  function removeFile(key:string){
    if(sending.current)return;
    replaceFiles(draftFiles.current.filter(a=>a.draftKey!==key));
    setPhoto(p=>p?.draftKey===key?null:p);removedFocus();
  }
  function clearFiles(){
    if(sending.current)return;
    ++fileBatch.current;loadingFiles.current=false;setAttaching(false);replaceFiles([]);
    setPhoto(p=>p?.draftKey?null:p);setNotice('');removedFocus();
  }
  async function addFiles(chosen:readonly File[]){
    if(!canAttach||loadingFiles.current||!chosen.length)return;
    loadingFiles.current=true;setAttaching(true);setNotice('');
    const batch=++fileBatch.current,problems:string[]=[];
    try{
      for(const file of chosen){
        if(batch!==fileBatch.current)break;
        if(draftFiles.current.length>=CHAT_FILES_MAX){problems.push('最多添加 4 个附件。');break;}
        try{
          const a=await readChatAttachment(file);
          if(batch!==fileBatch.current)break;
          // A removal may have happened during the decode. Merge into the live
          // draft, never reload the older attachment array from start of import.
          const sum=[...draftFiles.current,{...a,draftKey:crypto.randomUUID()}];
          if(sum.reduce((n,v)=>n+(v.kind==='image'?Math.floor(v.png.length*3/4):0),0)>CHAT_IMAGES_TOTAL)throw Error('图片附件合计最多 16 MB。');
          if(sum.reduce((n,v)=>n+(v.kind==='text'?new TextEncoder().encode(v.text).length:0),0)>CHAT_TEXT_TOTAL)throw Error('文本附件合计最多 32 KB。');
          replaceFiles(sum);
        }catch(e){problems.push(statusText(e));}
      }
      if(batch===fileBatch.current&&problems.length)setNotice(problems.slice(0,2).join(' '));
    }finally{if(batch===fileBatch.current){loadingFiles.current=false;setAttaching(false);input.current?.focus({preventScroll:true});}}
  }
  async function copyText(value:string,id:number){
    try{
      await window.allDesktop!.steward({op:'copy-chat-text',text:value});setCopied(id);
      if(copyTimer.current)clearTimeout(copyTimer.current);copyTimer.current=setTimeout(()=>setCopied(null),1700);
    }catch(e){setNotice(statusText(e));}
  }
  async function stopChat(){
    if(stopSent)return;setStopSent(true);
    try{await window.allDesktop!.steward({op:'stop'});}catch(e){setStopSent(false);setNotice(statusText(e));}
  }
  useEffect(()=>{if(!pending)setStopSent(false);},[pending]);
  function replyInComposer(){
    if(!portrait||lock.current)return;
    setPortraitComposer(portrait.id);setNotice('');
    requestAnimationFrame(()=>input.current?.focus({preventScroll:true}));
  }
  function regularChat(){
    if(staleAnswer)setPortraitDraft(null);
    setPortraitComposer(null);
    requestAnimationFrame(()=>input.current?.focus({preventScroll:true}));
  }
  async function pausePortrait(){
    if(!portrait||lock.current)return;
    lock.current=true;setAction(true);setNotice('');
    try{
      const r=await window.allDesktop!.steward({op:'pause-portrait',id:portrait.id});
      if('messages'in r){setState(r);setPortraitComposer(null);setPortraitDraft(null);setNotice(r.memoryNotice??'这轮先到这里。');}
    }catch(e){setNotice(statusText(e));}finally{lock.current=false;setAction(false);}
  }
  // A choice card can itself be taller than the former near-bottom threshold.
  // Use the reader's position before insertion, not the extra height just added.
  useEffect(()=>{
    const el=conversation.current,card=el?.querySelector<HTMLElement>('.steward-inquiry');
    if(!visible||!el||!card||draft||!followingConversation.current)return;
    el.scrollTop+=card.getBoundingClientRect().top-el.getBoundingClientRect().top-12;
  },[inquiry?.id,visible]);
  async function respond(step:'answer'|'skip'|'never',text?:string,fromChoice=false){
    if(!inquiry||lock.current)return;
    lock.current=true;setAction(true);setNotice('');
    try{const r=await window.allDesktop!.steward({op:'respond-inquiry',id:inquiry.id,action:step,text});
      if('messages' in r){
        if(portrait)followingConversation.current=true;
        setState(r);setAnswering(null);setAnswer('');setNotice(r.memoryNotice??'已更新。');
        if(portrait){setPortraitDraft(null);
          setPortraitComposer(!fromChoice&&step==='answer'&&r.inquiry?.mode==='portrait'&&r.portraitTask?.active?r.inquiry.id:null);}
      }}
    catch(e){setNotice(statusText(e));}finally{lock.current=false;setAction(false);}
  }
  function leaveRename(){
    setNameDraft(null);
    requestAnimationFrame(()=>renameButton.current?.focus());
  }
  async function saveNickname(event:FormEvent){
    event.preventDefault();
    if(lock.current||nameDraft===null)return;
    lock.current=true;setAction(true);setNotice('');
    try{
      const r=await window.allDesktop!.steward({op:'rename',nickname:nameDraft});
      if('messages' in r){setState(r);leaveRename();}
    }catch(e){setNotice(statusText(e));}
    finally{lock.current=false;setAction(false);}
  }
  function closeProfile(){
    setCard(null);
    requestAnimationFrame(()=>profileButton.current?.focus());
  }
  async function openCard(){
    if(lock.current)return;
    lock.current=true;setAction(true);setNotice('');
    try{const r=await window.allDesktop!.steward({op:'person-card'});
      if(!('messages' in r)||!r.personCard)throw Error('人物卡暂时无法打开，请重试。');
      setState(r);setCard(r.personCard);setNotebook(false);setNameDraft(null);
    }catch(e){setNotice(statusText(e));}finally{lock.current=false;setAction(false);}
  }
  function closeModel(){
    setModelDraft(null);setModelError('');setModelReview('');
    requestAnimationFrame(()=>modelButton.current?.focus({preventScroll:true}));
  }
  function closeApi(){
    setEditingApi(false);
    requestAnimationFrame(()=>modelButton.current?.focus({preventScroll:true}));
  }
  function editModel(){
    if(!state?.model)return;
    setEditingApi(false);
    if(state.api&&state.api.active!=='codex'){
      setNameDraft(null);setNotice('');setEditingApi(true);return;
    }
    const m=state.model,oldModel=retired(m),id=oldModel?'':(m.selected??''),opt=modelOption(m,id);
    const incompatible=!!m.effort&&!opt?.efforts?.includes(m.effort);
    setNameDraft(null);setModelError('');setNotice('');setModelDraft(id);
    setEffortDraft(incompatible?null:m.effort);
    setModelReview(oldModel?(m.options.length?'旧型号不再可选。请选择最新型号，或保存「自动」以继续。':'本机目录暂不可用，无法核对已保存的型号。可保存「自动」，或取消后稍后再试。'):
      incompatible?'当前型号已不支持原思考强度。请核对下方选项，再保存。':'');
  }
  function changeModel(id:string){
    if(!state?.model)return;
    const compatible=!effortDraft||modelOption(state.model,id)?.efforts?.includes(effortDraft);
    if(!compatible)setEffortDraft(null);
    setModelReview(compatible?'':'这个型号不支持之前的思考强度。已预选「跟随模型」，你也可以另选；保存后才生效。');
    setModelError('');setModelDraft(id);
  }
  async function saveModel(e:FormEvent){
    e.preventDefault();
    if(modelDraft===null||draftInvalid||pending||lock.current)return;
    lock.current=true;setAction(true);setModelError('');
    try {
      const r=await window.allDesktop!.steward({op:'set-model',model:modelDraft||null,effort:effortDraft});
      if('messages' in r){setState(r);closeModel();setNotice('已保存：'+modelLabel(r.model)+' · '+effortLabel(r.model)+'。');}
    }catch(err){setModelError(statusText(err));}
    finally{lock.current=false;setAction(false);}
  }
  async function saveCardPart(cmd:{op:'edit-person-card';edit:PersonCardEdit}|{op:'profile';profile:StewardProfile;expected?:StewardProfile}){
    if(lock.current||pending)throw Error('请等当前操作结束。');
    lock.current=true;setAction(true);
    try{const r=await window.allDesktop!.steward(cmd);
      if(!('messages' in r))throw Error('保存结果未确认。请核对人物卡后重试。');
      setState(r);if(r.personCard)setCard(r.personCard);
    }catch(e){throw Error(statusText(e));}
    finally{lock.current=false;setAction(false);}
  }
  async function artifactAction(command:{op:'artifact-access';enabled:boolean}|{op:'artifact-recheck'}|{op:'artifact-reveal';id:string}|{op:'forget-topic-metadata-grant'}){
    if(lock.current||!state)return;lock.current=true;setAction(true);setNotice('');
    try{const r=await window.allDesktop!.steward(command);if('messages' in r)setState(r);}
    catch(e){setNotice(statusText(e));}
    finally{lock.current=false;setAction(false);}
  }
  async function timelineAction(command:TimelineCommand){
    if(lock.current||pending||!state)throw Error('请等当前操作结束。');
    lock.current=true;setAction(true);
    try{const r=await window.allDesktop!.steward(command);
      if(!('messages' in r))throw Error('没有确认修改结果；请刷新后再核对。');
      setState(r);return r.memoryNotice;
    }catch(e){throw Error(statusText(e));}
    finally{lock.current=false;setAction(false);}
  }
  async function toggle() {
    if(lock.current || !state)return;
    lock.current=true;setAction(true);setNotice('');
    try {
      const r=await window.allDesktop!.steward({op:'project-context',enabled:!state.projectContext});
      if('messages' in r)setState(r);
    } catch(e){setNotice(statusText(e));}
    finally{lock.current=false;setAction(false);input.current?.focus();}
  }
  function receiveBroadcast(v:BroadcastView){
    setBroadcast(v);
    const source=broadcastSource.current;
    if(v.phase!=='draft'&&source?.id===v.id){setDraft(d=>d===source.text?'':d);if(v.contactOnly)setContactMode(false);broadcastSource.current=null;}
  }
  function leaveBroadcast(){setBroadcastOpen(false);requestAnimationFrame(()=>input.current?.focus({preventScroll:true}));}
  async function showBroadcast(text?:string,contactOnly=false,recordId?:string,target=metaTool,sourceText=text){
    if(lock.current||!state||state.demo||pending)return;
    lock.current=true;setAction(true);setNotice('');
    try{
      const r=await window.allDesktop!.broadcast(text!==undefined?(contactOnly&&target!=='codex'?{op:'meta-preview',target,text}:{op:contactOnly?'contact-preview':'preview',text}):recordId?{op:'get',id:recordId}:{op:'latest'});
      if(!r&&text!==undefined)throw Error('没有生成广播预览，原文仍在输入框。');
      if(recordId&&r?.id!==recordId)throw Error('找不到这条广播回执；没有打开其他广播。');
      if(r&&sourceText!==undefined)broadcastSource.current={id:r.id,text:sourceText};
      if(r)receiveBroadcast(r);else setBroadcast(null);
      setBroadcastOpen(true);setShowReports(false);
    }catch(e){setNotice(statusText(e));}finally{lock.current=false;setAction(false);}
  }
  async function send(e?:FormEvent){
    e?.preventDefault();
    if(staleAnswer)return;
    if(portraitAnswer){
      if(!pending&&!action&&!editingModel&&!editingApi&&composeValue.trim())await respond('answer',composeValue.trim());
      return;
    }
    const text=draft.trim();
    // Take the current draft after all synchronous edits, not the render that
    // created this event handler. Draft keys never cross the bridge.
    const payload:ChatAttachment[]=draftFiles.current.map(({draftKey:_,...attachment})=>attachment);
    const localTopic=parseAnySessionTopicQuery(text.startsWith(nickname)?text.slice(nickname.length).replace(/^[，,：:\s]+/u,''):text);
    const row=inline.at(-1),reply=text.replace(/[。！!]+$/u,'').trim();
    if(row?.receipt&&row.key===textTarget.current&&row.anchor===(state?.messages.at(-1)?.id??0)&&!contactMode&&!payload.length&&!loadingFiles.current&&!pending&&!lock.current&&!editingApi&&!editingModel&&
      ((row.receipt.state==='confirm'&&(/^(?:确认|确认执行|允许这次操作)$/u.test(reply)||reply===row.receipt.confirmation||
        (reply==='确认创建'&&row.receipt.confirmation?.includes('创建'))))||
       (['confirm','waiting'].includes(row.receipt.state)&&/^(?:取消|取消任务|不用了)$/u.test(reply)))){
      if(row.working||activeInline.current.has(row.key))return;
      lock.current=true;setAction(true);textTarget.current=null;setDraft(d=>d===draft?'':d);updateInline(row.key,{answeredWith:text});
      try{await desktopStep(row,/^(?:取消|不用了)/u.test(reply)?'cancel':'confirm');}
      finally{lock.current=false;setAction(false);}return;
    }
    if(text||payload.length)textTarget.current=null;
    if(contactMode||extractBroadcast(text)!==null){
      if(payload.length||loadingFiles.current){setNotice('广播只包含原文。请先移除附件，或另起普通聊天发送；本次没有发送。');return;}
      if(text&&!editingModel&&!editingApi)await showBroadcast(draft,contactMode);return;
    }
    if(!localTopic&&state&&!state.demo&&!editingModel&&!editingApi&&!pending&&!lock.current&&!payload.length&&!loadingFiles.current){
      const to=dispatchIntent(text);
      if(to&&/(?:^[\/／]派单|开(?:一个|个)?新会话|派给|交给)/u.test(text)){setDispatchDraft(to);setDraft('');return;}
    }
    if((!text&&!payload.length) || !state || state.demo || editingModel || editingApi || pending || lock.current || loadingFiles.current)return;
    if(!localTopic&&!payload.length){
      lock.current=true;setAction(true);setRouting(text);setNotice('');bottom();
      try{
        const intent=await window.allDesktop!.stewardIntent(text);
        if(intent.kind==='broadcast'||intent.kind==='contact'){
          lock.current=false;
          await showBroadcast(intent.kind==='broadcast'?'全体都有！'+intent.body:intent.body,intent.kind==='contact',undefined,intent.kind==='contact'?intent.tool:'codex',draft);
          return;
        }
        if(intent.kind==='desktop'||intent.kind==='clarify'){
          const key=crypto.randomUUID(),anchor=state.messages.at(-1)?.id??0;
          setDraft(d=>d===draft?'':d);
          const row:InlineTurn={key,anchor,text,...(intent.kind==='clarify'?{question:intent.question}:{app:intent.app,working:true})};
          setInline(rows=>[...rows,row]);setRouting('');if(intent.kind==='desktop')textTarget.current=key;
          if(intent.kind==='desktop'){
            try{
              const receipt:DesktopReceipt=await window.allDesktop!.desktopTask({op:'start',app:intent.app,goal:intent.goal});
              updateInline(key,{receipt,working:false});
            }catch(e){updateInline(key,{error:statusText(e),working:false});}
          }
          return;
        }
      }catch(e){setNotice('没能识别这条请求；没有执行操作，原文还在输入框。'+statusText(e));return;}
      finally{setRouting('');lock.current=false;setAction(false);}
      const delegation=dispatchIntent(text);
      if(delegation){setDispatchDraft(delegation);setDraft(d=>d===draft?'':d);return;}
    }
    const request={token:crypto.randomUUID(),draft,acknowledged:false};
    sending.current=request;
    lock.current=true;busySet(true);setNotice('');bottom();
    try {
      const r=await window.allDesktop!.steward({op:'send',text,sendToken:request.token,
        ...(state.api?{destination:{route:state.api.active,...(activeApi?{revision:activeApi.revision}:{})}}:{}),
        ...(payload.length?{attachments:payload}:{})});
      if('messages' in r){
        setState(r);
        if(!request.acknowledged)setDraft(d=>d===request.draft?'':d);
        if(r.sendNotice){
          setNotice(r.sendNotice+(payload.length?' 这次的附件已留在输入区。':''));
          if(payload.length)setDraft(v=>v||request.draft);
        }else if(payload.length)replaceFiles([]);
        if(r.personCard)setCard(r.personCard);
        if(r.openLoopsRequested)setOpenLoops(true);
        if(r.portraitOpened&&r.portraitTask?.active&&r.inquiry?.mode==='portrait'){
          setPortraitComposer(r.inquiry.id);
        }
      }
    } catch(e){setNotice(statusText(e));}
    finally{sending.current=null;lock.current=false;busySet(false);input.current?.focus({preventScroll:true});}
  }
  async function showLocalReport(report:'handoff'|'scope'){
    if(lock.current||!state||state.demo||pending)return;
    lock.current=true;setAction(true);setNotice('');
    try{
      // Explicit report, not a chat send. Leave the current text, attachments and portrait answer alone.
      const r=await window.allDesktop!.steward({op:'local-report',report});
      if('messages' in r){followingConversation.current=true;setState(r);setShowReports(false);bottom();}
      requestAnimationFrame(()=>reportsTrigger.current?.focus({preventScroll:true}));
    }catch(e){setNotice(statusText(e));}finally{lock.current=false;setAction(false);}
  }
  async function resume(id:number,index=0) {
    if(lock.current)return;
    lock.current=true;setAction(true);setNotice('');
    try{
      const r=await window.allDesktop!.steward({op:'continue',id,index});
      if('outcome' in r)setNotice(r.outcome==='selected'?'已定位到原会话。':r.outcome==='requested'
        ?'已发出打开请求，请在原工具确认。':r.reason==='preview_only'?'这是示例，不会启动真实应用。':
          r.reason==='desktop_reference'&&r.fallback?r.fallback:'暂时打不开原位置。请在「手边」检查该来源。');
    }catch(e){setNotice(statusText(e));}
    finally{lock.current=false;setAction(false);}
  }
  return <section className={'steward-shell'+(embedded?' steward-embedded':'')} aria-label="总管">
    <header className="steward-bar">
      <span className="steward-orbit" aria-hidden="true"><svg viewBox="0 0 32 32" fill="none">
        <path d="M7 21c4-8 9-11 17-10M8 25c8 0 15-8 15-17" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round"/>
        <circle cx="8" cy="25" r="2.3" fill="currentColor"/><circle cx="23" cy="8" r="2.3" fill="currentColor"/>
      </svg></span>
      <div className="steward-identity"><strong title={nickname}>{nickname}</strong><button type="button" className="memory-entry" disabled={!state||state.demo||editingProfile||editingApi||openLoops||broadcastOpen} aria-expanded={notebook}
        onClick={()=>{setModelDraft(null);setNameDraft(null);setNotebook(v=>!v);}}>记忆{state?.memory.pending?' · '+state.memory.pending+' 条待确认':''}</button></div>
      <div className="steward-bar-tools">
        <button ref={loopsTrigger} className="steward-loops-trigger" type="button" aria-expanded={openLoops}
          disabled={!state||state.demo||pending||action||editingProfile||editingApi||editing||editingModel||!!dispatchDraft||broadcastOpen}
          title="查看未验证的交付和中断的工作" onClick={()=>{if(openLoops)leaveLoops();else{setNotebook(false);setOpenLoops(true);}}}>未完成
          {loopCount>0&&<span className="ol-badge" aria-label={loopCount+' 项待跟进'}>{loopCount>99?'99+':loopCount}</span>}</button>
        <button ref={renameButton} className="steward-rename" type="button" disabled={!state||action||editingProfile||editingApi||openLoops||broadcastOpen}
          onClick={()=>{setModelDraft(null);setNotebook(false);setNameDraft(nickname);}}>改昵称</button>
      </div>
      <button className="steward-close" type="button" aria-label="收起总管" title="收起总管"
        onClick={embedded?onCollapse:hide}>{embedded
          ? <svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true">
            <rect x="2.5" y="4.5" width="15" height="11" rx="2" stroke="currentColor" strokeWidth="1.4"/>
            <path d="M12 5v10m-5-7 2 2-2 2" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round"/>
          </svg>:'×'}</button>
    </header>
    {broadcastOpen?<StewardBroadcast key={broadcast?.id??'empty'} view={broadcast} onUpdate={receiveBroadcast} onClose={leaveBroadcast}
      onCompose={()=>{setContactMode(false);setDraft(d=>d||'全体都有！');leaveBroadcast();}}/>:openLoops?<StewardOpenLoops visible={visible} onClose={leaveLoops} onCount={setLoopCount}/>:dispatchDraft?<StewardDispatch draft={dispatchDraft} onClose={()=>{setDispatchDraft(null);requestAnimationFrame(()=>input.current?.focus());}}/>:notebook && state?<StewardNotebook state={state} personOnly={editingProfile} close={()=>{setNotebook(false);if(!editingProfile)requestAnimationFrame(()=>input.current?.focus());}}/>:card&&state?
      <PersonCardView profile={state.profile} card={card} disabled={action||pending} onClose={closeProfile} onReview={()=>setNotebook(true)}
        onSaveProfile={(profile,expected?:StewardProfile)=>saveCardPart({op:'profile',profile,expected})}
        onSaveFact={edit=>saveCardPart({op:'edit-person-card',edit})}/>:<>
    {editing && <form className="steward-name-edit" onSubmit={saveNickname} onKeyDown={e=>{
      if(e.key==='Escape'&&!e.nativeEvent.isComposing){e.stopPropagation();e.preventDefault();leaveRename();}
    }}>
      <label htmlFor="steward-nickname">总管昵称</label>
      <input id="steward-nickname" ref={nameInput} maxLength={48} value={nameDraft} onChange={e=>setNameDraft(e.target.value)}
        placeholder="留空恢复为 O"/>
      <button type="button" onClick={leaveRename}>取消</button><button type="submit" disabled={action}>保存</button>
    </form>}
    <section className="steward-conversation" ref={conversation} aria-label="总管对话" aria-busy={pending} aria-live="polite" hidden={editingApi}
      onScroll={e=>{const el=e.currentTarget;const next=el.scrollHeight-el.scrollTop-el.clientHeight<110;followingConversation.current=next;setAway(!next);}}>
      {state && !state.messages.length && <article className="steward-message assistant">
        <header className="steward-message-byline"><h2>{nickname}</h2><span className="steward-message-source">本机欢迎语</span></header>
        <p>我在。你可以问「我有哪些项目」，也可以告诉我，你为什么想做其中一个。</p>
        {!state.demo&&!state.learning.enabled&&<button type="button" className="steward-resume" onClick={()=>setNotebook(true)}>让总管先整理本机记录</button>}
      </article>}
      {inline.filter(t=>!t.anchor||!state?.messages.some(m=>m.id===t.anchor)).map(t=><InlineAction key={t.key} row={t} nickname={nickname} onStep={desktopStep}/>)}
      {state?.messages.map(m=><Fragment key={m.id}><article className={'steward-message '+m.role}>
        <header className="steward-message-byline"><h2>{m.role==='user'?'你':nickname}</h2>
          {m.role==='assistant'&&<span className="steward-message-source">{responseSource(m.origin)}</span>}
        </header>{m.role==='assistant'&&m.timeline?<ProjectTimelineCard view={m.timeline} messageId={m.id} disabled={pending||action}
          perform={timelineAction} onSettings={()=>setNotebook(true)}/>:m.role==='assistant'?<ReplyText text={m.text} copy={v=>void copyText(v,m.id)}/>:<p>{m.text}</p>}
        {!!m.attachments?.length&&<ChatMediaList items={m.attachments} open={setPhoto}/>}
        {m.role==='assistant'&&!m.timeline&&<button type="button" className="steward-copy-reply" onClick={()=>void copyText(m.text,m.id)}>
          {copied===m.id?'已复制':'复制回复'}</button>}
        {m.role==='assistant'&&m.origin?.kind==='local'&&m.origin.reviewTopicAccess&&!state.demo&&<button type="button" className="steward-resume" disabled={pending||action} onClick={()=>setNotebook(true)}>查看检索权限</button>}
        {(m.delivery==='failed'||m.delivery==='interrupted')&&<div className="steward-delivery">
          <span>{m.delivery==='interrupted'?'上次等待已中断，原文已保留':'没收到回复，原文已保留'}</span>
          {!localComposer&&<button type="button" disabled={pending||action||!!draft}
            title={draft?'请先处理当前草稿':'将原文放回输入框，不会自动发送'}
            onClick={()=>{setDraft(d=>d||m.text);requestAnimationFrame(()=>input.current?.focus({preventScroll:true}));}}>取回原文</button>}
        </div>}
        {(m.suggestions??(m.suggestion?[m.suggestion]:[])).map((link,index)=><button key={index} className="steward-resume" disabled={pending||action}
          onClick={()=>void resume(m.id,index)}>
          {metadataOnly(link.provider)&&link.provider==='antigravity'?'查看定位':'打开原会话'} · {m.suggestions?PROVIDER_NAMES[link.provider]+' · ':''}{link.title}
        </button>)}
      </article>{inline.filter(t=>t.anchor===m.id).map(t=><InlineAction key={t.key} row={t} nickname={nickname} onStep={desktopStep}/>)}</Fragment>)}
      {routing&&<><article className="steward-message user"><header className="steward-message-byline"><h2>你</h2></header><p>{routing}</p></article><p className="steward-routing" role="status">{nickname}正在判断如何处理…</p></>}
      {broadcast&&broadcast.phase!=='draft'&&<article className="steward-message assistant" aria-label="最近查看的广播">
          <header className="steward-message-byline"><h2>{broadcast.contactOnly?'Codex 联络':'全员广播'}</h2><span className="steward-message-source">最近查看 · 工具回执</span></header>
        <p className="bc-chat-excerpt">{broadcast.body}</p>
          <button type="button" className="steward-resume" disabled={pending||action} onClick={()=>void showBroadcast(undefined,false,broadcast.id)}>查看这条广播回执</button>
      </article>}
      {!pending&&state?.artifactAccess?.prompt&&state.artifactAccess.available&&!state.demo&&
        <section className="steward-artifact-actions" aria-label="本机输出文件">
          {state.artifactAccess.detail&&<p role="status">{state.artifactAccess.detail}</p>}
          {state.artifactAccess.files.map(f=><button key={f.id} type="button" disabled={action}
            aria-label={'在文件夹中显示 '+f.name} onClick={()=>void artifactAction({op:'artifact-reveal',id:f.id})}>在文件夹中显示 · {f.name}</button>)}
          <button type="button" disabled={action} onClick={()=>void artifactAction(state.artifactAccess!.enabled?
            {op:'artifact-recheck'}:{op:'artifact-access',enabled:true})}>
            {state.artifactAccess.enabled?'重新查找文件':'授权文件名检索并重查'}</button>
          <small>仅在本机查文件名，不会再次调用模型。</small>
        </section>}
      {pending && <div className="steward-working" role="status">{state?.pending?nickname+'正在想…':'正在提交…'}</div>}
      {portrait&&<article key={portrait.id} className="steward-inquiry steward-portrait-inquiry" aria-label="了解你：补齐个人画像">
        <header><strong>了解你 · 第 {Math.min(state!.portraitTask!.answered+1,state!.portraitTask!.limit)} 问</strong>
          <small>最多 {state!.portraitTask!.limit} 问</small></header>
        <p>{portrait.question}</p>
        {!!portrait.choices?.length&&<>
          <small className="steward-choice-hint">{portraitDraft?.id===portrait.id&&portraitDraft.text.trim()?'正在手写回答。清空这段草稿即可改选。':'选一个最接近的回答，点选后记到本机。'}</small>
          <div className="steward-portrait-choices" role="group" aria-label="可选回答">
            {portrait.choices.map(choice=><button type="button" key={choice.answer} className="steward-portrait-choice"
              data-answer={choice.answer} disabled={pending||action||!!(portraitDraft?.id===portrait.id&&portraitDraft.text.trim())}
              onClick={e=>{if(e.detail<2)void respond('answer',choice.answer,true);}}>
              <strong>{choice.label}</strong>{choice.label!==choice.answer&&<span>{choice.answer}</span>}
            </button>)}
          </div>
        </>}
        <div className="steward-portrait-actions">
          <button type="button" className="steward-portrait-start steward-portrait-other" disabled={pending||action} onClick={replyInComposer}>其他 · 自己写</button>
          <button type="button" className="steward-portrait-pause" disabled={pending||action} onClick={()=>void pausePortrait()}>稍后再聊</button>
        </div>
        <details><summary>为什么问我？</summary>{portrait.reason}</details>
      </article>}
      {!portrait&&inquiry&&(!draft||answering===inquiry.id)&&<article className="steward-inquiry" aria-label="总管主动补问">
        <small>{nickname}想确认一件事 · 本机补问</small><p>{inquiry.question}</p>
        <details><summary>为什么问我？</summary>{inquiry.reason}</details>
        {answering===inquiry.id?<form onSubmit={e=>{e.preventDefault();void respond('answer',answer);}}>
          <label>你的回答<textarea autoFocus rows={2} maxLength={480} value={answer} onChange={e=>setAnswer(e.target.value)}/></label>
          <button disabled={action||pending||!answer.trim()}>回答并记住</button><button type="button" onClick={()=>setAnswering(null)}>取消</button>
        </form>:<div>{inquiry.facet==='scope'?<><button disabled={action||pending} onClick={()=>void respond('answer','是，需要跟进')}>需要跟进</button>
          <button disabled={action||pending} onClick={()=>void respond('answer','不用')}>不是项目</button></>:
          <>{inquiry.facet.startsWith('verify:')&&<button disabled={action||pending} onClick={()=>void respond('answer','是的')}>仍然准确</button>}
          <button disabled={action||pending} onClick={()=>{setAnswer('');setAnswering(inquiry.id);}}>{inquiry.facet.startsWith('verify:')?'更正':'回答'}</button></>}
          <button disabled={action||pending} onClick={()=>void respond('skip')}>稍后</button>
          <button disabled={action||pending} onClick={()=>void respond('never')}>不再问这条</button></div>}
      </article>}
    </section>
    {state?.api&&editingApi&&<StewardApiSettings settings={state.api} onClose={closeApi}
      onChange={setState} onLegacy={editModel} disabled={pending||action}/>}
    {state?.model&&editingModel&&<form id="steward-model-settings" className="steward-model-form" aria-labelledby="steward-model-heading" onSubmit={saveModel}
      onKeyDown={e=>{if(e.key==='Escape'&&!e.nativeEvent.isComposing){e.stopPropagation();e.preventDefault();if(!action)closeModel();}}}>
      <header><strong id="steward-model-heading">总管模型</strong><span>Codex 订阅</span></header>
      <div className="steward-model-fields"><div>
      <label htmlFor="steward-model-choice">普通聊天使用的模型</label>
      <select ref={modelSelect} id="steward-model-choice" value={modelDraft??''} disabled={action||pending}
        aria-describedby="steward-model-note" onChange={e=>changeModel(e.target.value)}>
        <option value="">{state.model.defaultModel?'自动 · '+state.model.defaultModel+'（跟随本机目录）':'自动 · 由 Codex 选择'}</option>
        {state.model.options.map(o=><option key={o.id} value={o.id}>{o.label&&o.label.toLowerCase()!==o.id.toLowerCase()?o.label+' · '+o.id:o.id}</option>)}
      </select></div><div>
      <label htmlFor="steward-effort-choice">思考强度</label>
      <select id="steward-effort-choice" value={effortDraft??''} disabled={action||pending||!draftOption?.efforts?.length}
        onChange={e=>{const raw=e.target.value;setEffortDraft(isStewardEffort(raw)?raw:null);setModelError('');setModelReview('');}}>
        <option value="">跟随模型{draftOption?.defaultEffort?'（默认：'+effortNames[draftOption.defaultEffort]+'）':''}</option>
        {draftOption?.efforts?.map(level=><option key={level} value={level}>{effortNames[level]} · {level}</option>)}
      </select></div></div>
      {(modelReview||draftInvalid)&&<p className="steward-model-review" role="status">{draftInvalid?'模型目录有变化，请重新选择型号或强度。':modelReview}</p>}
      {!draftOption?.efforts?.length&&<p>本机目录没有列出可调档位，只能跟随模型默认强度。</p>}
      <p id="steward-model-note">保存后从下一次模型请求起生效。本机回答不调用模型。</p>
      {state.model.catalogNote&&<details className="steward-model-explain"><summary>为什么只显示这些型号？</summary><p>{state.model.catalogNote}</p></details>}
      {modelError&&<p className="steward-model-error" role="alert">{modelError}</p>}
      <div className="steward-model-actions">{state.api&&!state.demo&&<button type="button" disabled={action||pending}
        onClick={()=>{setModelDraft(null);setEditingApi(true);}}>API 连接</button>}<button type="button" disabled={action} onClick={closeModel}>取消</button>
        <button type="submit" disabled={action||pending||draftInvalid}>{action?'保存中…':'保存'}</button></div>
    </form>}
    <footer className="steward-footer" hidden={editingModel||editingApi}>
      {away&&<button type="button" className="steward-latest" onClick={bottom}>↓ 回到最新</button>}
      {notice && <p className="steward-feedback" role="status">{notice}</p>}
      {contactMode&&!localComposer&&<div className="steward-portrait-route" data-bc-contact-route>
        <label>联络对象 <select aria-label="META 联络对象" disabled={action||pending} value={metaTool} onChange={e=>setMetaTool(e.target.value as typeof metaTool)}><option value="codex">Codex · META / O</option><option value="grokbot">Grok Bot · META</option><option value="dsh">DSH · META / O</option></select></label><span role="status">{metaTool==='codex'?'自动发送并核对':'手动转达、核对原回复'} · 不修改全局规则</span>
        {metaTool==='grokbot'&&<><button type="button" disabled={action||pending} onClick={()=>void checkGrokSetup(grokSetup?.state==='missing'?'draft':'status')}>{grokSetup?.state==='missing'?'请 Grok 主 Bot 建立 META':grokSetup?'重新核对 META':'检查或建立 META'}</button>
          {grokSetup?.state==='waiting'&&<button type="button" disabled={action||pending} onClick={()=>void checkGrokSetup('retry')}>未发送？重新打开草稿</button>}
          {grokSetup&&<small role="status">{grokSetup.note}</small>}</>}
        <button type="button" disabled={action||pending} onClick={()=>{setContactMode(false);setGrokSetup(null);input.current?.focus();}}>改为普通聊天</button>
      </div>}
      {localComposer&&<div className="steward-portrait-route">
        <span role="status">{staleAnswer?'这道补问已结束。草稿没有发送。':'正在回答补问 · 仅保存到本机'}</span>
        <button type="button" disabled={action||pending} onClick={regularChat}>普通聊天</button>
      </div>}
      <div className={'steward-compose-surface'+(dragging?' is-dragging':'')}
        onDragOver={e=>{if(e.dataTransfer.types.includes('Files')){e.preventDefault();e.dataTransfer.dropEffect=canAttach?'copy':'none';if(canAttach)setDragging(true);}}}
        onDragLeave={e=>{if(!e.currentTarget.contains(e.relatedTarget as Node))setDragging(false);}}
        onDrop={e=>{if(e.dataTransfer.types.includes('Files')){e.preventDefault();setDragging(false);void addFiles(Array.from(e.dataTransfer.files));}}}>
      {!localComposer&&(files.length>0||attaching)&&<div className="steward-draft-media">
        <div className="steward-draft-media-head"><span role="status">{busy?'发送中的附件':
          attaching?(files.length?'已添加 '+files.length+' 个 · 还有附件在准备':'正在准备附件…'):'待发送附件 · '+files.length+' 个'}</span>
          <button type="button" disabled={busy} onClick={clearFiles}>清空附件</button></div>
        <ChatMediaList items={files} open={setPhoto} remove={removeFile} locked={busy}/>
      </div>}
      <form onSubmit={e=>void send(e)}>
        <textarea ref={input} aria-label={localComposer?'本机补问的回答':contactMode?'给 '+metaLabel+' 的消息':'你想跟'+nickname+'聊什么？'}
          placeholder={localComposer?'回答上面这一问…':contactMode?'写给 '+metaLabel+'；先预览…':'和'+nickname+'聊…'} value={composeValue}
          rows={2} maxLength={localComposer?480:contactMode?4000:2000} readOnly={(busy&&!sending.current?.acknowledged)||!!staleAnswer||(portraitAnswer&&action)}
          onChange={e=>{if(portraitAnswer)setPortraitDraft({id:portrait!.id,text:e.target.value});else if(!staleAnswer)setDraft(e.target.value);}}
          onPaste={e=>{const images=Array.from(e.clipboardData.files).filter(f=>f.type.startsWith('image/'));
            if(canAttach&&images.length){e.preventDefault();void addFiles(images);}}}
          onKeyDown={e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.nativeEvent.isComposing&&e.keyCode!==229){
            e.preventDefault();void send();
          }}}/>
        {state?.pending&&!localComposer?<button type="button" className="steward-stop" disabled={stopSent} onClick={()=>void stopChat()}>{stopSent?'正在停止…':'停止'}</button>
          :<button type="submit" disabled={!state||state.demo||staleAnswer||(!composeValue.trim()&&(localComposer||!files.length))||pending||action||attaching}>{localComposer?'回答并记住':contactMode?'预览联络消息':extractBroadcast(composeValue)!==null?'预览广播':'发送'}</button>}
      </form>
      {!localComposer&&<div className="steward-media-tools">
        <input ref={fileInput} type="file" accept={acceptsChatFiles} hidden multiple
          onChange={e=>{const picked=Array.from(e.currentTarget.files??[]);e.currentTarget.value='';void addFiles(picked);}}/>
        <button type="button" title="选择图片或文本，也可拖放、粘贴截图" disabled={!canAttach||attaching} onClick={()=>fileInput.current?.click()}><ClipIcon/>{attaching?'正在准备…':'添加附件'}</button>
        <span>{contactMode?'仅发送本条文字 · Shift+Enter 换行':dragging?'放开以添加附件':files.length?'图片只随本轮发送；不会自动转发到后续对话':'可粘贴截图 · Shift+Enter 换行'}</span>
        {!state?.demo&&<details className="steward-more-tools" ref={moreTools} onBlur={e=>{if(e.relatedTarget&&!e.currentTarget.contains(e.relatedTarget as Node))closeTools();}}
          onKeyDown={e=>{if(e.key==='Escape'&&e.currentTarget.open){e.preventDefault();e.stopPropagation();closeTools();e.currentTarget.querySelector('summary')?.focus();}}}>
          <summary title="更多工具" aria-label="更多工具"><svg width="20" height="16" viewBox="0 0 20 16" fill="currentColor" aria-hidden="true"><circle cx="4" cy="8" r="1.6"/><circle cx="10" cy="8" r="1.6"/><circle cx="16" cy="8" r="1.6"/></svg></summary>
          <div><button type="button" data-bc-entry disabled={!state||pending||action} onClick={()=>{closeTools();void showBroadcast();}}>广播记录与回执</button>
            {!contactMode&&<button type="button" data-bc-contact-compose disabled={!state||pending||action||attaching||!!files.length} onClick={()=>{closeTools();setContactMode(true);setNotice('');input.current?.focus();}}>管理 Agent 联络</button>}
          </div>
        </details>}
      </div>}
      </div>
      <div className="steward-meta">
        {localComposer?<span>本机补问不调用模型</span>:contactMode?<span>接收方：{metaLabel}</span>:state?.demo?<span>示例不连接模型</span>:<button ref={modelButton} type="button" className="steward-model-trigger"
          aria-expanded={editingModel||editingApi} aria-controls={state?.api&&state.api.active!=='codex'?'steward-api-settings':'steward-model-settings'}
          disabled={!state?.model||pending||action} title="配置总管的模型连接" onClick={editModel}>
          {activeApi?<><span>{activeApi.label}</span><strong>{activeApi.model}</strong>
            <span className="steward-effort-label">{activeApi.effort?'思考：'+effortNames[activeApi.effort]:'思考：模型默认'}</span></>:
            state?.api&&state.api.active===null?<strong>模型连接</strong>:<>
            <span>模型</span><strong>{state?.model?modelLabel(state.model):'读取中…'}</strong>
            {state?.model&&<span className="steward-effort-label">{effortLabel(state.model)}</span>}</>}
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="m4 6 4 4 4-4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"/></svg>
        </button>}
        {!embedded && state?.shortcut && <span className="steward-keys">{STEWARD_SHORTCUT} · Esc</span>}
        <div className="steward-options">
          {!localComposer&&!state?.demo&&<button ref={reportsTrigger} type="button" aria-expanded={showReports} disabled={!state||pending||action||editingModel||editingApi}
            title={state?.handoffUpdated?'上次简报中的接手会话有新活动，不代表已完成。':'查看工作交接和本机观察范围'}
            onClick={()=>setShowReports(v=>!v)}>本机简报{state?.handoffUpdated&&<span className="steward-update-label"> · 有更新</span>}</button>}
          {!localComposer&&<button type="button" className="steward-dispatch-trigger" disabled={!state||pending||action||files.length>0}
            onClick={()=>setDispatchDraft(dispatchIntent(draft)??{target:'codex',text:draft.trim()})}>派任务</button>}
          <button ref={profileButton} type="button" className="steward-card-trigger" aria-expanded={editingProfile} disabled={!state||action||state.demo}
            onClick={()=>void openCard()}>我的人物卡</button>
          <button type="button" aria-pressed={state?.projectContext??false} disabled={!state||pending||action||state.demo} onClick={()=>void toggle()}>
            {state?.projectContext?'已参考本机项目':'参考本机项目'}
          </button>
        </div>
      </div>
      {showReports&&!localComposer&&!editingModel&&!editingApi&&<div className="steward-report-choices" role="group" aria-label="只读本机简报">
        <button type="button" disabled={pending||action} onClick={()=>void showLocalReport('handoff')}>工作交接{state?.handoffUpdated?' · 查看新活动':''}</button>
        <button type="button" disabled={pending||action} onClick={()=>void showLocalReport('scope')}>观察范围</button>
        {state?.artifactAccess?.available&&<button type="button" disabled={pending||action} aria-pressed={state.artifactAccess.enabled}
          onClick={()=>void artifactAction({op:'artifact-access',enabled:!state.artifactAccess!.enabled})}>
          {state.artifactAccess.enabled?'关闭反重力文件名检索':'启用反重力文件名检索'}</button>}
        {state?.remembersTopicMetadata&&<button type="button" disabled={pending||action}
          onClick={()=>void artifactAction({op:'forget-topic-metadata-grant'})}>关闭反重力会话预览与产物名检索授权</button>}
        <small>不调用模型，不发送草稿或附件。</small>
      </div>}
      {!localComposer&&!contactMode&&activeApi&&<div className="steward-api-destination">
        {activeApi.baseUrl} · {/^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?=[:/]|$)/iu.test(activeApi.baseUrl)?'本机接口':'API 供应商计费'}
        {' · '}{activeApi.vision?'已允许发图':'仅文本'} · {activeApi.shareContext?'可附带已授权上下文':'仅发本轮'}
      </div>}
    </footer>
    </>}
    {photo&&<ChatImagePreview photo={photo} close={()=>setPhoto(null)}
      remove={!busy&&photo.draftKey?()=>removeFile(photo.draftKey!):undefined}/>}
  </section>;
}
