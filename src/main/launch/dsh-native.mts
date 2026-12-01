import { spawn } from 'node:child_process';
import { lstat, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, win32 } from 'node:path';
import { createInterface } from 'node:readline';
import { dshPowerShellEnv } from './dsh-powershell.mjs';

export type DshNativeResult = 'selected'|'absent'|'unconfirmed';
const exactId = /^[A-Za-z0-9_-]{1,160}$/;
const eqPath = (a:string,b:string) => win32.normalize(a).toLowerCase() === win32.normalize(b).toLowerCase();

// Only the opt-in bridge's accessibility controls, never Chromium DOM, a chat
// textbox, a URL, user keystrokes or clipboard contents. No transcript reads.
// The constants below are NOT supplied by renderer/preferences/environment.
// Public only to exercise this exact protocol with a private fixture executable.
export const dshNativeProbeScript = String.raw`
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
function Say($line){[Console]::Out.WriteLine($line);[Console]::Out.Flush()}
function Quit($line){Say $line;exit 0}
function Gate($name){Say $name;if([Console]::In.ReadLine() -cne 'go'){Quit 'ABSENT'}}
try {
 Add-Type -AssemblyName UIAutomationClient
 Add-Type -AssemblyName UIAutomationTypes
 $null=Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class DshOwnedWindow {
 delegate bool E(IntPtr h, IntPtr p);
 [DllImport("user32.dll")] static extern bool EnumWindows(E cb,IntPtr p);
 [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h,out int pid);
 [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
 [DllImport("user32.dll")] static extern bool IsWindowEnabled(IntPtr h);
 [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h,uint relation);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h,StringBuilder b,int size);
 [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
 [DllImport("user32.dll")] static extern bool ShowWindowAsync(IntPtr h,int command);
 [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
 public static IntPtr[] MatchWindows(int[] pids,bool visibleOnly){var found=new List<IntPtr>();var ids=new HashSet<int>(pids);
 EnumWindows((h,p)=>{int id; GetWindowThreadProcessId(h,out id);
 if(ids.Contains(id) && (!visibleOnly || IsWindowVisible(h)) && GetWindow(h,4)==IntPtr.Zero){var b=new StringBuilder(100);
 GetClassName(h,b,b.Capacity);if(b.ToString()=="Chrome_WidgetWin_1")found.Add(h);}return true;},IntPtr.Zero);return found.ToArray();}
 public static bool Enabled(IntPtr h){return IsWindowEnabled(h);}
 public static bool Visible(IntPtr h){return IsWindowVisible(h);}
 public static void Reveal(IntPtr h){if(IsIconic(h))ShowWindowAsync(h,9);SetForegroundWindow(h);}
}
'@
 $binary=$env:ALL_DSH_NATIVE_EXE
 $product='DeepSeek Harness';$fileVersion='0.2.0-rc.2';$procName='DeepSeek Harness'
 $identity=[Diagnostics.FileVersionInfo]::GetVersionInfo($binary)
 if($identity.ProductName -cne $product -or $identity.FileDescription -cne $product -or $identity.FileVersion -cne $fileVersion){Quit 'ABSENT'}
 function Processes {
   @([Diagnostics.Process]::GetProcessesByName($procName) | Where-Object {
     try{[string]::Equals($_.MainModule.FileName,$binary,[StringComparison]::OrdinalIgnoreCase)}catch{$false}
   } | ForEach-Object {$_.Id})
 }
 function Window {
   $ids=@(Processes); if(!$ids.Count){return [IntPtr]::Zero}
   $hs=[DshOwnedWindow]::MatchWindows([int[]]$ids,$true)
   if($hs.Count -ne 1 -or ![DshOwnedWindow]::Enabled($hs[0])){return [IntPtr]::Zero};return $hs[0]
 }
 function TrayWindow {
   $ids=@(Processes);if(!$ids.Count){return [IntPtr]::Zero}
   # No title guessing. A modal/disabled, visible, missing or ambiguous window is not a tray wake candidate.
   $hs=[DshOwnedWindow]::MatchWindows([int[]]$ids,$false)
   if($hs.Count -ne 1 -or [DshOwnedWindow]::Visible($hs[0]) -or ![DshOwnedWindow]::Enabled($hs[0])){return [IntPtr]::Zero}
   return $hs[0]
 }
 function RequestKnownDesktop {
   # In the pinned Windows binary second-instance invokes focusPrimaryWindow on the existing owner.
   # No URI handler, argv payload, shell, profile switch, restart or session selection occurs here.
   $startInfo=New-Object Diagnostics.ProcessStartInfo
   $startInfo.FileName=$binary;$startInfo.WorkingDirectory=[IO.Path]::GetDirectoryName($binary)
   $startInfo.UseShellExecute=$false
   $child=[Diagnostics.Process]::Start($startInfo);if($child){$child.Dispose()}
 }
 $rootLabel='ALL root:'+$env:ALL_DSH_NATIVE_ROOT
 $native=$env:ALL_DSH_NATIVE_ID;$ackLabel='ALL selected:'+$native
 function Find($at,$type,[string]$name,[bool]$ignoreCase=$false) {
   $flag=[Windows.Automation.PropertyConditionFlags]::None
   if($ignoreCase){$flag=[Windows.Automation.PropertyConditionFlags]::IgnoreCase}
   $t=New-Object Windows.Automation.PropertyCondition ([Windows.Automation.AutomationElement]::ControlTypeProperty),$type
   $n=New-Object Windows.Automation.PropertyCondition ([Windows.Automation.AutomationElement]::NameProperty),$name,$flag
   $c=New-Object Windows.Automation.AndCondition $t,$n
   $a=$at.FindAll([Windows.Automation.TreeScope]::Descendants,$c)
   if($a.Count -ne 1){return $null};return $a.Item(0)
 }
 function BridgeGroup($h) {
   if($h -eq [IntPtr]::Zero -or (Window) -ne $h){return $null}
   $win=[Windows.Automation.AutomationElement]::FromHandle($h)
   $group=Find $win ([Windows.Automation.ControlType]::Group) 'ALL session bridge'
   if(!$group -or !(Find $group ([Windows.Automation.ControlType]::Text) $rootLabel $true)){return $null}
   return $group
 }
 function Controls($h) {
   $group=BridgeGroup $h
   if(!$group){return $null}
   $edit=Find $group ([Windows.Automation.ControlType]::Edit) 'ALL session ID'
   $btn=Find $group ([Windows.Automation.ControlType]::Button) 'ALL open session'
   if(!$edit -or !$btn -or !$edit.Current.IsEnabled){return $null}
   return @{Group=$group; Edit=$edit; Button=$btn}
 }
 $w=Window
 if($w -eq [IntPtr]::Zero -and $env:ALL_DSH_NATIVE_START -ceq '1'){
   $hidden=TrayWindow
   if($hidden -ne [IntPtr]::Zero){
     Gate 'WAKE'
     if((TrayWindow) -ne $hidden){Quit 'ABSENT'}
   }else{
     if(@(Processes).Count -ne 0){Quit 'ABSENT'}
     Gate 'START'
     if(@(Processes).Count -ne 0){Quit 'ABSENT'}
   }
   RequestKnownDesktop
   $until=[DateTime]::UtcNow.AddSeconds(7)
   do{$w=Window
      if($hidden -ne [IntPtr]::Zero -and $w -ne [IntPtr]::Zero -and $w -ne $hidden){Quit 'ABSENT'}
      if($w -ne [IntPtr]::Zero -and (BridgeGroup $w)){break};Start-Sleep -Milliseconds 150
   }while([DateTime]::UtcNow -lt $until)
 }
 $group=BridgeGroup $w
 if(!$group){Quit 'ABSENT'}
 $expand=Find $group ([Windows.Automation.ControlType]::Button) 'ALL expand session bridge'
 if($expand){
   Gate 'EXPAND'
   $group=BridgeGroup $w;if(!$group){Quit 'ABSENT'}
   $expand=Find $group ([Windows.Automation.ControlType]::Button) 'ALL expand session bridge'
   if(!$expand -or !$expand.Current.IsEnabled){Quit 'ABSENT'}
   $expand.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
   $until=[DateTime]::UtcNow.AddMilliseconds(1600)
   do{if(Controls $w){break};Start-Sleep -Milliseconds 80}while([DateTime]::UtcNow -lt $until)
 }
 $ui=Controls $w;if(!$ui){Quit 'ABSENT'}
 Gate 'EDIT'
 $ui=Controls $w;if(!$ui){Quit 'ABSENT'}
 $value=$ui.Edit.GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern)
 if($value.Current.IsReadOnly){Quit 'ABSENT'}
 $value.SetValue($native)
 # Confirm the exact field accepted the identifier, and a user switch,
 # ambiguous app window, or unmount cannot redirect the subsequent action.
 $ui=Controls $w;if(!$ui){Quit 'ABSENT'}
 $value=$ui.Edit.GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern)
 if($value.Current.Value -cne $native -or !$ui.Button.Current.IsEnabled){Quit 'ABSENT'}
 Gate 'INVOKE'
 $ui=Controls $w;if(!$ui){Quit 'ABSENT'}
 $v=$ui.Edit.GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern)
 if($v.Current.Value -cne $native -or !$ui.Button.Current.IsEnabled){Quit 'ABSENT'}
 $action=$ui.Button.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern)
 Say 'DISPATCH'
 $action.Invoke()
 $end=[DateTime]::UtcNow.AddSeconds(4)
 do{
   $ui=Controls $w
   if(!$ui){Quit 'UNCONFIRMED'}
   $ack=Find $ui.Group ([Windows.Automation.ControlType]::Text) $ackLabel
   if($ack -and $ack.Current.Name -ceq $ackLabel -and (Window) -eq $w){
     Gate 'FOCUS'
     $ui=Controls $w;if(!$ui -or !(Find $ui.Group ([Windows.Automation.ControlType]::Text) $ackLabel)){Quit 'UNCONFIRMED'}
     [DshOwnedWindow]::Reveal($w);Quit 'SELECTED'
   }
   Start-Sleep -Milliseconds 90
 }while([DateTime]::UtcNow -lt $end)
 Quit 'UNCONFIRMED'
} catch {Quit 'FAIL'}
`;

async function fileAt(path:string,dir=false){
  const s=await lstat(path);
  return !s.isSymbolicLink() && (dir?s.isDirectory():s.isFile()) && eqPath(await realpath(path),path);
}
// Explicit host-side protocol. Only the known native script receives stdin and
// can issue these gates. Script failures after Invoke must never trigger a
// second launch. Unknown output is not evidence of a successful handoff.
export async function runDshBridgeProbe(ps:string,script:string,env:NodeJS.ProcessEnv,stillCurrent:()=>boolean,timeout=20000):Promise<DshNativeResult>{
  const child=spawn(ps,['-NoLogo','-NoProfile','-NonInteractive','-STA','-EncodedCommand',
    Buffer.from(script,'utf16le').toString('base64')],{shell:false,windowsHide:true,env,stdio:['pipe','pipe','ignore']});
  return new Promise(resolve=>{
    let finished=false, invoked=false, startAllowed=false, expanded=false, edited=false, permitted=false, focus=false, result:DshNativeResult|null=null;
    const current=()=>{try{return stillCurrent();}catch{return false;}};
    const lines=createInterface({input:child.stdout});
    const end=(answer:DshNativeResult)=>{if(finished)return;finished=true;clearTimeout(timer);lines.close();child.stdin.destroy();resolve(answer);};
    const timer=setTimeout(()=>{child.kill();end(invoked||permitted?'unconfirmed':'absent');},timeout);
    child.stdin.on('error',()=>{}); // normal race with a helper closing its pipe
    lines.on('line',line=>{
      if(finished||result!==null)return;
      if(line==='START'||line==='WAKE'||line==='EXPAND'||line==='EDIT'||line==='INVOKE'||line==='FOCUS'){
        const launch=line==='START'||line==='WAKE';
        const allowed=current() && (launch?!startAllowed&&!expanded&&!edited&&env.ALL_DSH_NATIVE_START==='1':
          line==='EXPAND'?!expanded&&!edited:line==='EDIT'?!edited:line==='INVOKE'?edited&&!permitted:invoked&&!focus);
        if(allowed){if(launch)startAllowed=true;else if(line==='EXPAND')expanded=true;else if(line==='EDIT')edited=true;
          else if(line==='INVOKE')permitted=true;else focus=true;}
        child.stdin.write(allowed?'go\n':'stop\n');return;
      }
      if(line==='DISPATCH'&&permitted){invoked=true;return;}
      if(line==='ABSENT'){result=invoked?'unconfirmed':'absent';return;}
      if(line==='SELECTED'&&invoked&&focus){result=current()?'selected':'unconfirmed';return;}
      if(line==='UNCONFIRMED'||line==='FAIL')result=invoked?'unconfirmed':'absent';
    });
    child.once('error',()=>end(invoked||permitted?'unconfirmed':'absent'));
    child.once('close',()=>end(result??(invoked||permitted?'unconfirmed':'absent')));
  });
}

export async function openDshNative(root:string,nativeId:string,stillCurrent:()=>boolean,allowStart=false):Promise<DshNativeResult>{
  if(process.platform!=='win32'||!exactId.test(nativeId)||!process.env.SystemRoot||!stillCurrent())return 'absent';
  // Never bind a custom profile, import, link or copy to the running app.
  const home=homedir(),expected=join(home,'.dsh');
  if(!eqPath(expected,root) || !win32.isAbsolute(root))return 'absent';
  try{
    const ps=join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
    const exe=join(home,'AppData','Local','Programs','DeepSeek Harness','DeepSeek Harness.exe');
    if(!await fileAt(root,true)||!await fileAt(exe)||!await fileAt(ps)||!stillCurrent())return 'absent';
    return await runDshBridgeProbe(ps,dshNativeProbeScript,{...dshPowerShellEnv(ps,process.env),ALL_DSH_NATIVE_EXE:exe,ALL_DSH_NATIVE_ROOT:await realpath(root),
      ALL_DSH_NATIVE_ID:nativeId,ALL_DSH_NATIVE_START:allowStart?'1':'0'},stillCurrent);
  } catch {return 'absent';}
}

