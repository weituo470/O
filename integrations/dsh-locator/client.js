// Loader bundle for DSH Desktop 0.2.0-rc.2. No network, clipboard or Node imports.
window.__ModuleLoader__.load({
  id: 'all-dsh-locator',
  factory: function (require) {
    const React = require('react');
    const h = React.createElement;
    // Installation replaces the complete quoted literal using JSON.stringify.
    const root = "__ALL_DSH_SOURCE_ROOT_JSON__";
    const bound = /^[A-Za-z]:\\[^\\]/.test(root) && !/[\x00-\x1f<>"|?*]/.test(root) &&
      !root.slice(2).includes(':') && !root.includes('/') && !root.split('\\').some(s => s==='.' || s==='..');
    const sessionId = id => typeof id==='string' && id.length>=1 && id.length<=168 &&
      !/[^A-Za-z0-9_-]/.test(id);

    // Use the same root snapshots as the native workspace list. A visible row
    // retained by mainView is not the current conversation behind another panel.
    function createModel(sessions, workspaces, panels, open) {
      let snap = {draft:'',ack:'',note:''};
      let mounted = false;
      const listeners = new Set();
      let disposers = [];
      let pending = null;
      const stop = () => { if(pending) clearTimeout(pending.timer); pending=null; };
      const send = next => {
        snap=next;
        for(const f of listeners) f();
      };
      const proof = id => {
        if(!bound || !sessionId(id)) return false;
        const list=sessions.getSnapshot(), ws=workspaces.getSnapshot();
        if(list.phase!=='ready' || ws.phase!=='ready' || ws.state!=='idle' ||
            !Array.isArray(ws.archivedSessionIds) || ws.archivedSessionIds.includes(id) ||
            !Array.isArray(list.ids) || !list.ids.includes(id) || !Object.hasOwn(list.byId,id)) return false;
        const row=list.byId[id];
        // Subagent rows can require a parent-scoped address. Never guess it.
        return row?.id===id && row.blank===false && row.origin!=='subagent';
      };
      const matches = id => {
        if(!proof(id) || panels.getSnapshot().activePanelId!==null) return false;
        const owners=Object.values(sessions.getSnapshot().byId).filter(row=>row?.retainedBy?.mainView>0);
        return owners.length===1 && owners[0].id===id;
      };
      function onSourceChange() {
        if(pending && pending.armed) {
          const turn=pending;
          try {
            if(!mounted || snap.draft!==turn.id || Date.now()>=turn.until || !proof(turn.id)) {
              stop(); send({...snap,ack:'',note:'尚未确认选中会话。'}); return;
            }
            if(matches(turn.id)) {
              stop(); send({draft:turn.id,ack:turn.id,note:'已在 DSH 选中这条会话。'}); return;
            }
            const panel=panels.getSnapshot().activePanelId;
            const moved=Object.values(sessions.getSnapshot().byId).some(r=>r?.retainedBy?.mainView>0 &&
              r.id!==turn.id && !turn.before.includes(r.id));
            if(moved || (panel!==null && panel!==turn.panel)) {
              stop(); send({...snap,ack:'',note:'选择已变更。'}); return;
            }
          } catch { stop(); send({...snap,ack:'',note:'暂时无法确认会话。'}); return; }
        }
        if(!snap.ack) return;
        let same=false;
        try { same=matches(snap.ack); } catch { /* disconnected sources revoke the receipt */ }
        if(!same) send({...snap,ack:'',note:''});
      }
      return {
        getSnapshot:()=>snap,
        subscribe(listener) {
          listeners.add(listener);
          if(!mounted) {
            mounted=true;
            disposers=[sessions,workspaces,panels].map(source=>source.subscribe(onSourceChange));
            onSourceChange();
          }
          return ()=>{
            listeners.delete(listener);
            if(!listeners.size) {
              mounted=false;
              stop();
              for(const dispose of disposers) dispose();
              disposers=[]; snap={draft:'',ack:'',note:''};
            }
          };
        },
        edit(id) {
          if(mounted && id!==snap.draft) { stop(); send({draft:id,ack:'',note:''}); }
        },
        request(id) {
          if(!mounted) return;
          stop();
          // Read the actual input as well as the event-driven draft (native
          // accessibility clients can set a textbox without a React change).
          send({draft:id,ack:'',note:''});
          try {
            if(!proof(id)) { send({draft:id,ack:'',note:'当前列表中没有可打开的匹配会话。'}); return; }
            // The UI service can return before the selection projection gets
            // delivered. Observe this request only; never dispatch a second open.
            const turn={id,armed:false,until:Date.now()+1500,panel:panels.getSnapshot().activePanelId,
              before:Object.values(sessions.getSnapshot().byId).filter(r=>r?.retainedBy?.mainView>0).map(r=>r.id)};
            pending=turn;
            turn.timer=setTimeout(()=>{
              if(pending===turn) { stop(); send({...snap,ack:'',note:'尚未确认选中会话。'}); }
            },1500);
            open(id); // existing ID only, no creation, retries or messages
            if(mounted && pending===turn && snap.draft===id) {
              turn.armed=true; send({draft:id,ack:'',note:'正在核对当前会话…'}); onSourceChange();
            }
          } catch {
            stop(); if(mounted) send({draft:id,ack:'',note:'暂时无法确认会话。'});
          }
        }
      };
    }

    const inject=['slots','sessions','workspaces','layout','uiWorkspace'];
    function apply(ctx) {
      const sessions=ctx.get('sessions'), workspaces=ctx.get('workspaces'), layout=ctx.get('layout'), ui=ctx.get('uiWorkspace');
      function Bridge({wide=true}) {
        if(wide!==false) return h(ExpandedBridge);
        const stamp='ALL root:'+root;
        return h('div',{role:'group','aria-label':'ALL session bridge',style:{width:40,minWidth:0,textAlign:'center'}},
          bound && h('span',{'aria-label':stamp,title:stamp,style:{display:'block',fontSize:12,overflow:'hidden',
            whiteSpace:'nowrap',textOverflow:'ellipsis'}},stamp),
          h('button',{type:'button','aria-label':'ALL expand session bridge',
            title:'展开侧栏以定位会话',onClick:()=>layout.toggleSidebar()},'ALL'));
      }
      function ExpandedBridge() {
        const [model]=React.useState(()=>createModel(sessions.list,workspaces.list,layout.panelInfo,id=>ui.openSession(id)));
        const state=React.useSyncExternalStore(model.subscribe,model.getSnapshot,model.getSnapshot);
        const input=React.useRef(null);
        const outline={font:'inherit',fontSize:14,color:'inherit',minWidth:0,boxSizing:'border-box'};
        const ack=state.ack ? 'ALL selected:'+state.ack : '';
        const stamp='ALL root:'+root;
        const line={display:'block',overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap',fontSize:12};
        const submit=()=>model.request(input.current?.value ?? state.draft);
        return h('div',{role:'group','aria-label':'ALL session bridge',style:{minWidth:0,width:'100%',padding:'5px 0'}},
          h('span',{style:{fontSize:14,fontWeight:600}},'ALL · 定位会话'),
          bound ? h('span',{title:stamp,'aria-label':stamp,style:line},stamp) : h('span',{style:line},'未配置本机来源'),
          h('div',{style:{display:'flex',gap:4,marginTop:3}},
            h('input',{ref:input,type:'text','aria-label':'ALL session ID',placeholder:'原生会话 ID',autoComplete:'off',
              spellCheck:false,maxLength:168,disabled:!bound,value:state.draft,
              onInput:e=>model.edit(e.currentTarget.value),onChange:e=>model.edit(e.currentTarget.value),
              onKeyDown:e=>{if(e.key==='Enter' && !e.nativeEvent.isComposing){e.preventDefault();e.stopPropagation();submit();}},
              style:{...outline,flex:'1 1 0',fontSize:16,width:0}}),
            h('button',{type:'button','aria-label':'ALL open session',disabled:!bound,onClick:submit,style:outline},'打开')),
          h('div',{'aria-live':'polite',style:line},state.note),
          ack && h('span',{'aria-label':ack,title:ack,style:line},ack));
      }
      ctx.slots.inject('sidebar.footer.action',()=>ctx.slots.register(
        {name:'sidebar.footer.action',id:'all-dsh-locator',order:800},Bridge));
    }
    return {inject,apply};
  }
});
