(() => {
  // Solely a self-contained product example. No requests, stored data or app launches.
  const timeline = [
    {id:'notes', life:46, tool:'手边笔记', mark:'记', lane:'reflection', y:76, title:'为什么要做潮汐笔记', progress:'这是项目最早的一条记录：想给分散的灵感一个能找回的地方。', next:'回到这条记录核对原始目标。'},
    {id:'testers', life:24, tool:'活动笔记', mark:'活', lane:'life', y:20, title:'记录线下访谈', progress:'最近活动：整理了两条关于离线写作的反馈。这不是功能已实现的证据。', next:'把反馈和当前的开发进展对照起来。'},
    {id:'grok', life:12, tool:'Grok Bot', mark:'G', lane:'development', y:49, title:'在 Grok Bot 定下第一版范围', progress:'已确认：先做好快速记一条，不在第一版加入协作。', next:'回到对应 Bot 核对为什么暂缓协作。'},
    {id:'plan', life:7, tool:'项目笔记', mark:'记', lane:'reflection', y:75, title:'把复盘问题写成清单', progress:'待确认：下一步要优先验证断网、重启还是多设备冲突。', next:'先验证会影响草稿完整性的那一步。'},
    {id:'dsh', life:3, tool:'DSH', mark:'D', lane:'development', y:46, title:'在 DSH 定位草稿重复', progress:'最近活动：已记录两种触发方式；没有证据表明都修复了。', next:'从 DSH 的原调试会话复查触发条件。'},
    {id:'codex', life:0, tool:'Codex', mark:'›_', lane:'development', y:54, title:'整理离线草稿逻辑', progress:'已确认：草稿可在断网时保存。待验证：重启后能否恢复。', next:'在 Codex 原会话继续检查重启恢复。'},
  ];
  const group = document.getElementById('demo-nodes');
  const ranges = [...document.querySelectorAll('[data-days]')];
  const note = document.getElementById('chart-note');
  const detail = ['detail-meta','detail-title','detail-progress','detail-next'].map(x=>document.getElementById(x));
  if (!group || !note || detail.some(x=>!x)) return;
  let days=5, active='codex';
  function select(item, fromKeyboard=false) {
    active=item.id;
    for (const node of group.querySelectorAll('button')) node.setAttribute('aria-pressed', String(node.dataset.node===active));
    detail[0].textContent = item.tool+' · '+(item.life===0?'今天':item.life+' 天前');
    detail[1].textContent = item.title;
    detail[2].textContent = item.progress;
    const label=document.createElement('strong');label.textContent='建议接续';
    detail[3].replaceChildren(label,document.createTextNode(' '+item.next));
    if (fromKeyboard) group.querySelector('[data-node="'+active+'"]')?.focus();
  }
  function draw() {
    const visible=timeline.filter(item=>item.life<=days);
    const mobile=matchMedia('(max-width: 430px)').matches;
    group.replaceChildren();
    for (const [i,item] of visible.entries()){
      const button=document.createElement('button');
      button.type='button';button.className='demo-node';button.dataset.node=item.id;button.dataset.lane=item.lane;
      const min=mobile?(visible.length>4?12:29):(visible.length>4?20:28), max=mobile?89:91;
      button.style.setProperty('--x',(min+(max-min)*i/Math.max(1,visible.length-1))+'%');
      button.style.setProperty('--y', item.y+'%');
      button.setAttribute('aria-label',item.tool+'：'+item.title);
      const mark=document.createElement('span');mark.className='mark';mark.textContent=item.mark;mark.setAttribute('aria-hidden','true');
      const tool=document.createElement('span');tool.className='tool';tool.textContent=item.tool;tool.setAttribute('aria-hidden','true');
      button.append(mark,tool);button.addEventListener('click',()=>select(item));
      group.append(button);
    }
    for(const button of ranges)button.setAttribute('aria-pressed',String(Number(button.dataset.days)===days));
    note.textContent = '最近 '+days+' 天 · '+visible.length+' 段会话';
    select(visible.find(item=>item.id===active)??visible.at(-1));
  }
  for(const range of ranges)range.addEventListener('click',()=>{
    const n=Number(range.dataset.days);
    if(![5,15,50].includes(n)||n===days)return;
    days=n;draw();
  });
  group.addEventListener('keydown',e=>{
    if(!['ArrowRight','ArrowLeft'].includes(e.key))return;
    const visible=timeline.filter(item=>item.life<=days);
    const here=visible.findIndex(item=>item.id===e.target.dataset?.node);
    if(here<0)return;
    e.preventDefault();select(visible[(here+(e.key==='ArrowRight'?1:-1)+visible.length)%visible.length],true);
  });
  matchMedia('(max-width: 430px)').addEventListener('change',draw);
  draw();
})();
