import { execFile } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { dshPowerShellEnv } from './dsh-powershell.mjs';

export const dshHome=()=>join(homedir(),'.dsh');
const normalize=(s:string)=>win32.normalize(s).replace(/[\\/]+$/,'').toLowerCase();
export function isDefaultDsh(root:string) {
  const home=dshHome();
  return process.platform==='win32' && normalize(root)===normalize(home) &&
    (!process.env.DSH_HOME || normalize(process.env.DSH_HOME)===normalize(home));
}
const shell=promisify(execFile);
type Mode='Install'|'Remove'|'Status';
type Report={ok:boolean;state:string;code:string;restartRequired?:boolean};
export async function bridgeCommand(mode:Mode,root:string,current:()=>boolean):Promise<Report>{
  const fail={ok:false,state:'unsupported',code:'install_failed'};
  if(!isDefaultDsh(root)||!process.env.SystemRoot||!current())return fail;
  const script=fileURLToPath(new URL('../../../../scripts/dsh-bridge-setup.ps1',import.meta.url));
  const ps=join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  try {
    if(normalize(realpathSync.native(ps))!==normalize(ps) || normalize(realpathSync.native(script))!==normalize(script) || !current())return fail;
    let stdout='';
    try {
      const res=await shell(ps,['-NoLogo','-NoProfile','-NonInteractive','-File',script,'-Mode',mode,'-SourceRoot',root,
        ...(mode==='Status'?[]:['-Consent'])],{windowsHide:true,shell:false,timeout:25000,maxBuffer:32768,env:dshPowerShellEnv(ps,process.env)});
      stdout=res.stdout;
    } catch(e){stdout=String((e as {stdout?:string}).stdout??'');}
    const r=JSON.parse(stdout.replace(/^\uFEFF/,'').trim());
    return r && typeof r.ok==='boolean' && typeof r.state==='string' && typeof r.code==='string' ? r : fail;
  }catch{return fail;}
}
// Do not start a DSH process just to find out whether a connector exists.
export async function bridgeInstalled(root:string,current:()=>boolean):Promise<boolean>{
  if(!isDefaultDsh(root)||!current() || !existsSync(join(root,'profiles','desktop','node_modules','all-dsh-locator','package.json'))) return false;
  const r=await bridgeCommand('Status',root,current);
  return r.ok && r.state==='enabled' && current();
}
export async function manageDshBridge(mode:Exclude<Mode,'Status'>,root:string,current:()=>boolean,
    confirm:()=>Promise<boolean>,run=bridgeCommand) {
  if(!isDefaultDsh(root) || !current())return '仅支持已授权的本机默认 DSH 来源，未更改配置。';
  if(!await confirm())return '已取消，未更改 DSH 配置。';
  if(!current())return '来源权限已变化，未更改 DSH 配置。';
  const r=await run(mode,root,current);
  if(r.ok && mode==='Install' && r.state==='enabled')return '已启用。如果 DSH 已在运行，请保存工作并退出重开一次，再点原会话。';
  if(r.ok && mode==='Remove' && r.state==='not-installed')return '扩展已移除。下次打开 DSH 生效，会话保留。';
  if(r.code==='profile_busy')return 'DSH 配置正在使用中。请保存工作、完全退出 DSH，再点一次。ALL 不会强制关闭它。';
  if(r.code==='host_unsupported')return '此扩展仅支持已验证的 DSH Desktop 0.2.0-rc.2，未更改配置。';
  if(['conflict','files_changed','patch_unsupported'].includes(r.code))return '已有 DSH 配置或扩展与安装条件不符。请保留现有配置，不要手动覆盖；可使用原文件定位。';
  return '未能完成扩展设置。请核对受支持的 DSH 桌面版本和默认来源；仍可定位原会话文件。';
}
