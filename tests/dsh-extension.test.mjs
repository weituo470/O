import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {apply as hostApply} from '../integrations/dsh-locator/index.js';

const base=new URL('../integrations/dsh-locator/',import.meta.url);
const read=name=>readFileSync(new URL(name,base),'utf8');
const manifest=JSON.parse(read('package.json')), source=read('client.js');
const literal='"__ALL_DSH_SOURCE_ROOT_JSON__"', root='C:\\fixture\\DSH 根';
const A='session-503c6fc3-5a1b-42b3-98b2-4021d716fc0e', B='eca34d45-6045-4e3b-8773-99aea07e75a8';
function boot(react,rootPath=root,clock={setTimeout,clearTimeout,Date}) {
  let mod;const code=rootPath===null?source:source.replace(literal,()=>JSON.stringify(rootPath));
  runInNewContext(code,{...clock,window:{__ModuleLoader__:{load(x){assert.equal(x.id,manifest.name);mod=x.factory(id=>{
    assert.equal(id,'react','no arbitrary modules');return react;
  });}}}}, {timeout:1000, filename:'all-dsh-locator/client.js'});
  assert.deepEqual([...mod.inject],['slots','sessions','workspaces','layout','uiWorkspace']);return mod;
}
function store(value){
  const listeners=new Set();
  return {getSnapshot:()=>value,subscribe:f=>{listeners.add(f);return()=>listeners.delete(f);},
    set(update){value=update(value);for(const f of [...listeners])f();},count:()=>listeners.size};
}
const makeRow=id=>({id,blank:false,retainedBy:{}});
function services(){
  const sessions=store({phase:'ready',ids:[A,B],byId:{[A]:makeRow(A),[B]:makeRow(B)}});
  const workspaces=store({phase:'ready',state:'idle',archivedSessionIds:[]}),panel=store({activePanelId:null});
  const opens=[];let registered,behavior;
  const select=id=>sessions.set(s=>({...s,byId:Object.fromEntries(Object.entries(s.byId).map(([k,v])=>[
    k,{...v,retainedBy:k===id?{mainView:1}:{}},
  ]))}));
  const services={sessions:{list:sessions},workspaces:{list:workspaces},
    layout:{panelInfo:panel,toggleSidebar(){}},uiWorkspace:{openSession(id){opens.push(id);if(behavior)behavior(id);else select(id);}}};
  const ctx={get(name){assert.ok(name in services);return services[name];},slots:{
    inject(slot,cb){assert.equal(slot,'sidebar.footer.action');cb();},
    register(options,component){assert.equal(options.name,'sidebar.footer.action');assert.equal(options.id,'all-dsh-locator');registered=component;}
  }};
  return {sessions,workspaces,panel,opens,select,ctx,component:()=>registered,setBehavior(fn){behavior=fn;}};
}

test('DSH: static discovery contract, inert host and accessible bindings (real React markup)',()=>{
  assert.equal(manifest.dsh.client.platform,'web'); assert.equal(manifest.exports['./client'],'./client.js');
  assert.deepEqual(manifest.dsh.bundle.patch,['./cordis.patch.yml']);assert.ok(read('cordis.patch.yml').includes('name: '+manifest.name));
  assert.equal(source.split(literal).length,2,'exactly one installer substitution');
  assert.equal(hostApply(new Proxy({},{get(){throw Error('host side effect');}})),undefined);
  for(const [stamp,disabled] of [[root,false],[null,true],['C:\\x\\..\\y',true]]){
    const native=services();boot(React,stamp).apply(native.ctx);
    const html=renderToStaticMarkup(React.createElement(native.component(),{wide:true}));
    for(const name of ['ALL session bridge','ALL session ID','ALL open session'])assert.ok(html.includes('aria-label="'+name+'"'));
    assert.equal(html.includes('aria-label="ALL root:'+root+'"'),!disabled);
    assert.equal(/<input[^>]+disabled/.test(html),disabled);
    assert.ok(!html.includes('ALL selected:'));
    const rail=renderToStaticMarkup(React.createElement(native.component(),{wide:false}));
    assert.match(rail,/ALL expand session bridge/);assert.ok(!rail.includes('ALL session ID'));
    assert.ok(rail.includes('aria-label="ALL session bridge"'));assert.equal(rail.includes('aria-label="ALL root:'+root+'"'),!disabled);
  }
});

// A deterministic component host, scoped to one DSH slot (no DOM, OS, or real
// DSH profile). Notify real component subscriptions on every native store change.
function mount(stamp=root,clock){
  const native=services();let pos=0, slots=[],cleanups=[];
  const react={createElement:React.createElement,useState(init){const k=pos++;return [slots[k]??=init()];},
    useRef(init){const k=pos++;return slots[k]??={current:init};},
    useSyncExternalStore(sub,get){const k=pos++;if(!slots[k]){slots[k]=true;cleanups.push(sub(()=>{}));}return get();}};
  boot(react,stamp,clock).apply(native.ctx);
  const Inner=native.component()({wide:true}).type;
  function render(){pos=0;return Inner();}
  function find(name){const scan=node=>{
    if(!node||typeof node!=='object')return;
    if(node.props?.['aria-label']===name)return node;
    return React.Children.toArray(node.props?.children).map(scan).find(Boolean);
  };return scan(render());}
  function choose(id){
    const input=find('ALL session ID');
    input.props.ref.current={value:id};input.props.onInput({currentTarget:{value:id}});
    find('ALL open session').props.onClick();
  }
  function unmount(){cleanups.splice(0).forEach(f=>f());slots=[];}
  render();
  return {...native,choose,find,unmount};
}
test('DSH: A → B → A, raw ID only; changing input, main selection, panel, archive and unmount revoke the receipt',()=>{
  const x=mount(), ack=id=>!!x.find('ALL selected:'+id);
  for(const id of [A,B,A]){x.choose(id);assert.ok(ack(id));assert.ok(!ack(id===A?B:A));}
  assert.deepEqual(x.opens,[A,B,A]);
  x.find('ALL session ID').props.onChange({currentTarget:{value:B}});assert.ok(!ack(A));
  x.choose(A);x.select(B);x.select(A);assert.ok(!ack(A),'do not resurrect ACK after navigation away and back');
  x.choose(A);x.panel.set(()=>({activePanelId:'settings'}));assert.ok(!ack(A));
  x.panel.set(()=>({activePanelId:null}));assert.ok(!ack(A));
  x.choose(A);x.workspaces.set(s=>({...s,archivedSessionIds:[A]}));assert.ok(!ack(A));
  x.workspaces.set(s=>({...s,archivedSessionIds:[]}));x.choose(A);assert.ok(ack(A));
  x.unmount();for(const src of [x.sessions,x.panel,x.workspaces])assert.equal(src.count(),0);
  assert.ok(!ack(A),'a remounted bridge does not report an old selection');
});
test('DSH: refuse missing, blank, archived, uncertain, stale-source or subagent; never fallback to a new chat',()=>{
  const x=mount();
  x.choose(A.replace(/^session-/,'')); x.choose('__proto__');x.choose(A+'\n'); x.choose(' '+B);
  x.workspaces.set(s=>({...s,archivedSessionIds:[A]})); x.choose(A);
  x.workspaces.set(s=>({...s,archivedSessionIds:[],state:'error'})); x.choose(B);
  x.workspaces.set(s=>({...s,state:'idle'})); x.sessions.set(s=>({...s,phase:'pending'})); x.choose(B);
  x.sessions.set(s=>({...s,phase:'ready',byId:{[A]:{...makeRow(A),blank:true},[B]:{...makeRow(B),origin:'subagent'}}}));
  x.choose(A);x.choose(B);assert.deepEqual(x.opens,[]);
  x.sessions.set(s=>({...s,byId:{[A]:makeRow(A),[B]:makeRow(B)}}));
  x.setBehavior(()=>{}); x.choose(A);assert.deepEqual(x.opens,[A]);assert.ok(!x.find('ALL selected:'+A),'dispatch alone is not ACK');
  x.setBehavior(()=>{throw Error('offline');}); x.choose(A);assert.ok(!x.find('ALL selected:'+A));
  const noRoot=mount(null);noRoot.choose(A);assert.deepEqual(noRoot.opens,[]);
});
test('DSH: asynchronously observed selection only confirms the live request, once and before deadline',()=>{
  const timers=[],schedule={now:500};
  const clock={Date:{now:()=>schedule.now},setTimeout(fn,ms){
    const t={fn,ms,cleared:false};timers.push(t);return t;},clearTimeout(t){t.cleared=true;}};
  const x=mount(root,clock), ack=id=>!!x.find('ALL selected:'+id);
  x.setBehavior(()=>{});x.choose(A);assert.ok(!ack(A));
  x.select(A);assert.ok(ack(A));assert.deepEqual(x.opens,[A]);
  x.choose(B);assert.ok(!ack(B));x.find('ALL session ID').props.onInput({currentTarget:{value:A}});
  x.select(B);assert.ok(!ack(B));
  x.choose(A);const older=timers.at(-1);x.choose(B);assert.ok(ack(B));
  older.fn();assert.ok(ack(B),'late timer from a different turn cannot revoke current ACK');
  x.choose(A);x.workspaces.set(s=>({...s,archivedSessionIds:[A]}));
  x.workspaces.set(s=>({...s,archivedSessionIds:[]}));x.select(A);assert.ok(!ack(A));
  x.choose(B);schedule.now+=2000;x.select(B);assert.ok(!ack(B),'timer delayed but deadline already exceeded');
  x.choose(A);timers.at(-1).fn();x.select(A);assert.ok(!ack(A),'deadline callback invalidates pending');
  x.choose(B);const last=timers.at(-1);x.unmount();assert.ok(last.cleared);
  last.fn();x.select(B);assert.ok(!ack(B),'no pending proof survives unmount');
  assert.deepEqual(x.opens,[A,B,A,B,A,B,A,B],'exactly one dispatch per requested action');
});
