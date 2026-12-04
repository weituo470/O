/** Local-only plan. Labels are literal, never selectors, commands or model instructions. */
export type BgStep={op:'click'|'see';label:string}|{op:'type';label:string;text:string};
export function parseBgPlan(raw:string):BgStep[]{
  if(typeof raw!=='string'||raw.length>2400)throw Error('最多 8 步，每步一行。');
  const lines=raw.trim().split(/\r?\n/).filter(x=>x.trim());
  if(!lines.length||lines.length>8)throw Error('请输入 1–8 步。');
  return lines.map(line=>{const m=/^(点击|核对|填写)\s*「([^「」\p{C}]{1,80})」(?:\s*[=＝]\s*(.{1,500}))?$/u.exec(line.trim());
    if(!m||(m[1]==='填写')!==!!m[3]||m[3]&&/\p{C}/u.test(m[3]))throw Error('格式：点击「按钮」、填写「输入框」=文字、核对「控件」。');
    return m[1]==='填写'?{op:'type',label:m[2],text:m[3]}:{op:m[1]==='点击'?'click':'see',label:m[2]};});
}
export type BgReport={note:string;controls:string[];completed:number};
export function proposedStep(answer:string,labels:readonly string[]){
  const m=/^(点击|填写|核对) ([1-8])(?:=(.{1,300}))?$/u.exec(answer.trim());
  if(!m||!labels[Number(m[2])-1]||(m[1]==='填写')!==!!m[3])throw Error('模型没有给出可核对的单一步骤；未操作。');
  const plan=m[1]+'「'+labels[Number(m[2])-1]+'」'+(m[3]?'='+m[3]:'');parseBgPlan(plan);return plan;
}
