# Windows PowerShell 5.1; caller obtains explicit user consent before passing -Consent.
# Offline. Only edits the desktop profile bundle list; never edits either user YAML layer.
[CmdletBinding()]
param(
  [Parameter(Mandatory=$true)][ValidateSet('Install','Remove','Status')][string]$Mode,
  [Parameter(Mandatory=$true)][string]$SourceRoot,
  [switch]$Consent,
  [switch]$Fixture
)
$ErrorActionPreference='Stop'
$fmt=New-Object System.Text.UTF8Encoding($false,$true)
$code='install_failed'; $state='unsupported'; $restart=$false; $lock=$null; $ownsLock=$false
$pkg='all-dsh-locator'; $names=@('package.json','index.js','client.js','cordis.patch.yml')
function Refuse([string]$message){$script:code=$message; throw [InvalidOperationException]::new($message)}
function Answer([bool]$ok){
  [Console]::OutputEncoding=New-Object System.Text.UTF8Encoding($false)
  [Console]::WriteLine((@{ok=$ok;state=$script:state;code=$script:code;restartRequired=$script:restart}|ConvertTo-Json -Compress))
}
function Same([string]$a,[string]$b){return [string]::Equals($a,$b,[StringComparison]::OrdinalIgnoreCase)}
function Full([string]$p){
  if([string]::IsNullOrWhiteSpace($p) -or $p -notmatch '^[A-Za-z]:[\\/]' -or $p.Substring(2) -match '[:*?"<>|\x00-\x1f]'){Refuse 'source_mismatch'}
  $v=[IO.Path]::GetFullPath($p).TrimEnd('\')
  if(-not (Same $v ($p.Replace('/','\').TrimEnd('\')))){Refuse 'source_mismatch'}
  return $v
}
function Safe([string]$p){
  for($part=$p;$part;$part=[IO.Path]::GetDirectoryName($part)){
    try{$attr=[IO.File]::GetAttributes($part); if(($attr -band [IO.FileAttributes]::ReparsePoint) -ne 0){Refuse 'conflict'}}
    catch [System.IO.FileNotFoundException]{} catch [System.IO.DirectoryNotFoundException]{}
  }
}
function Exists([string]$p){return ([IO.File]::Exists($p) -or [IO.Directory]::Exists($p))}
function Text([string]$p,[int]$limit=262144){
  Safe $p
  if(-not [IO.File]::Exists($p) -or [IO.FileInfo]::new($p).Length -gt $limit){Refuse 'profile_unsupported'}
  return $fmt.GetString([IO.File]::ReadAllBytes($p))
}
function Put([string]$p,[byte[]]$bytes){
  Safe $p
  $stream=[IO.File]::Open($p,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
  try{$stream.Write($bytes,0,$bytes.Length);$stream.Flush($true)}finally{$stream.Dispose()}
}
function Digest([byte[]]$b){$sha=[Security.Cryptography.SHA256]::Create();try{return [BitConverter]::ToString($sha.ComputeHash($b)).Replace('-','')}finally{$sha.Dispose()}}
function CanonPatch([string]$raw){
  try{$j=($raw.TrimStart([char]0xfeff)|ConvertFrom-Json -ErrorAction Stop)}catch{Refuse 'profile_unsupported'}
  if($j.private -ne $true -or $null -eq $j.dsh.profile -or $j.dsh.profile.bundles -isnot [Array]){Refuse 'profile_unsupported'}
  foreach($key in @('dsh','profile','bundles')){
    if([regex]::Matches($raw,'(?<!\\)"'+$key+'"\s*:').Count -ne 1){Refuse 'profile_unsupported'}
  }
  $re='"bundles"\s*:\s*(?<arr>\[\s*"[A-Za-z0-9@./_~-]+"(?:\s*,\s*"[A-Za-z0-9@./_~-]+")*\s*\])'
  $m=[regex]::Match($raw,$re)
  if(-not $m.Success){Refuse 'profile_unsupported'}
  $arr=$m.Groups['arr'];$list=@([regex]::Matches($arr.Value,'"([A-Za-z0-9@./_~-]+)"')|ForEach-Object{$_.Groups[1].Value})
  if($list.Count -ne $j.dsh.profile.bundles.Count -or $list.Count -gt 256){Refuse 'profile_unsupported'}
  for($i=0;$i -lt $list.Count;$i++){if($list[$i] -cne $j.dsh.profile.bundles[$i]){Refuse 'profile_unsupported'}}
  if($list -cnotcontains '@deepseek-ai/dsh-base' -or $list -cnotcontains '@deepseek-ai/dsh-web-app' -or @($list|Select-Object -Unique).Count -ne $list.Count){Refuse 'profile_unsupported'}
  return @{group=$arr;list=$list}
}
function AtomicManifest([string]$from,[string]$to){
  if((Text $manifest) -cne $from){Refuse 'files_changed'}
  $temp=Join-Path $profileDir ('.all-dsh-manifest-'+[Guid]::NewGuid().ToString('N')+'.tmp')
  Put $temp $fmt.GetBytes($to)
  try{[IO.File]::Replace($temp,$manifest,[System.Management.Automation.Language.NullString]::Value)}finally{if([IO.File]::Exists($temp)){[IO.File]::Delete($temp)}}
}
function HostMatches {
  $loc=[Environment]::GetFolderPath('LocalApplicationData');$dir=Join-Path $loc 'Programs\DeepSeek Harness'
  $exe=Join-Path $dir 'DeepSeek Harness.exe';$asar=Join-Path $dir 'resources\app.asar'
  Safe $exe;Safe $asar
  if(-not [IO.File]::Exists($exe) -or -not [IO.File]::Exists($asar)){return $false}
  $info=[Diagnostics.FileVersionInfo]::GetVersionInfo($exe)
  if($info.ProductName -cne 'DeepSeek Harness' -or $info.ProductVersion -cne '0.2.0.0'){return $false}
  # This precise shipped archive contains Desktop 0.2.0-rc.2, host protocol 4,
  # ui-workspace/client-modules 0.2.0-rc.2 and cordis 4.0.4. Reaudit on update.
  return (Get-FileHash -LiteralPath $asar -Algorithm SHA256).Hash -ceq '983CA71114E6DFD353FC79AF5A1F9481A250EE64C2A3C757673029B811B23BC2'
}
function Payload {
  $dir=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\integrations\dsh-locator'))
  $files=@{};$token='"__ALL_DSH_SOURCE_ROOT_JSON__"'
  foreach($n in $names){$v=Text (Join-Path $dir $n) 131072
    if($n -eq 'client.js'){
      if([regex]::Matches($v,[regex]::Escape($token)).Count -ne 1){Refuse 'payload_unsupported'}
      $literal=ConvertTo-Json -InputObject $root -Compress
      $v=$v.Replace($token,$literal)
    }
    $files[$n]=$fmt.GetBytes($v)
  }
  $p=$fmt.GetString($files['package.json'])|ConvertFrom-Json
  if($p.name -cne $pkg -or $p.version -cne '0.1.0' -or $p.scripts -or $p.dependencies -or @($p.dsh.bundle.patch).Count -ne 1 -or $p.dsh.bundle.patch[0] -cne './cordis.patch.yml'){Refuse 'payload_unsupported'}
  return $files
}
function VerifyOwned {
  if(-not [IO.Directory]::Exists($owner) -or -not [IO.Directory]::Exists($dest)){Refuse 'conflict'}
  if(@([IO.Directory]::GetFileSystemEntries($owner)).Count -ne 2 -or @([IO.Directory]::GetFileSystemEntries($dest)).Count -ne 4){Refuse 'files_changed'}
  $receipt=(Text $record 32768)|ConvertFrom-Json
  if($receipt.schema -ne 1 -or $receipt.name -cne $pkg -or -not (Same $receipt.root $root)){Refuse 'conflict'}
  foreach($n in $names){$f=Join-Path $dest $n;$v=Text $f 131072;$h=Digest $fmt.GetBytes($v);if($receipt.files.$n -cne $h){Refuse 'files_changed'}}
  $before=Text $backup
  if((Digest $fmt.GetBytes($before)) -cne $receipt.before){Refuse 'files_changed'}
  return @{receipt=$receipt;before=$before}
}
try {
  if($Mode -ne 'Status' -and -not $Consent){Refuse 'consent_required'}
  $root=Full $SourceRoot
  if($Fixture){
    # Test-only hook: never maps to a user's real profile, even with a forged environment.
    $tmp=[IO.Path]::GetTempPath().TrimEnd('\');$dir=[IO.Path]::GetDirectoryName($root)
    if(-not (Same $dir $tmp) -or [IO.Path]::GetFileName($root) -notmatch '^all-dsh-setup-[0-9a-f]{32}$' -or (Text (Join-Path $root '.synthetic-fixture') 100) -cne 'ALL-DSH-SETUP-FIXTURE-v1'){Refuse 'source_mismatch'}
  } else {
    $def=Join-Path ([Environment]::GetFolderPath('UserProfile')) '.dsh'
    if(-not (Same $root $def) -or (-not [string]::IsNullOrWhiteSpace($env:DSH_HOME) -and -not (Same (Full $env:DSH_HOME) $root))){Refuse 'source_mismatch'}
  }
  Safe $root
  $profileDir=Join-Path $root 'profiles\desktop';$manifest=Join-Path $profileDir 'package.json';$modules=Join-Path $profileDir 'node_modules'
  $owner=Join-Path $profileDir '.all-dsh-locator-v1';$dest=Join-Path $modules $pkg
  $backup=Join-Path $owner 'package.before.json';$record=Join-Path $owner 'receipt.json';$lockPath=Join-Path $profileDir 'lock'
  foreach($f in @($manifest,$modules,$dest,$owner,$backup,$record,$lockPath)){Safe $f}
  if(-not [IO.Directory]::Exists($profileDir)){Refuse 'profile_unsupported'}
  # A synthetic fixture tests the offline installer even on a build machine
  # without DSH; live installs always verify the actual installed host.
  if(-not $Fixture -and $Mode -ne 'Remove' -and -not (HostMatches)){Refuse 'host_unsupported'}
  if($Mode -ne 'Status'){
    # Use Desktop's public project-manager lock semantics: CreateNew, PID + LF.
    # Never take over or delete an existing lock, even if seemingly stale.
    try{$lock=[IO.File]::Open($lockPath,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::Read);$ownsLock=$true}
    catch{Refuse 'profile_busy'}
    $b=$fmt.GetBytes([string]$PID+[char]10);$lock.Write($b,0,$b.Length);$lock.Flush($true)
  }
  $raw=Text $manifest;$patch=CanonPatch $raw;$enabled=$patch.list -ccontains $pkg
  if($enabled -or (Exists $owner) -or (Exists $dest)){
    $state='conflict'
    if(-not $enabled){Refuse 'conflict'}
    $proof=VerifyOwned;$state='enabled'
  }else{$state='not-installed'}
  if($Mode -eq 'Install' -and $state -eq 'not-installed'){
    $files=Payload;$pos=$patch.group.Index+$patch.group.Length-1
    $next=$raw.Insert($pos,', "'+$pkg+'"')
    if((CanonPatch $next).list -cnotcontains $pkg){Refuse 'profile_unsupported'}
    $h=@{};foreach($n in $names){$h[$n]=Digest $files[$n]}
    $invoice=@{schema=1;name=$pkg;root=$root;before=(Digest $fmt.GetBytes($raw));after=(Digest $fmt.GetBytes($next));files=$h}
    $madeOwner=$false;$madeDest=$false;$madeModules=$false
    try{
      if(-not (Exists $modules)){[void][IO.Directory]::CreateDirectory($modules);$madeModules=$true}
      [void][IO.Directory]::CreateDirectory($owner);$madeOwner=$true
      Put $backup $fmt.GetBytes($raw);Put $record $fmt.GetBytes(($invoice|ConvertTo-Json -Depth 4 -Compress))
      [void][IO.Directory]::CreateDirectory($dest);$madeDest=$true
      foreach($n in $names){Put (Join-Path $dest $n) $files[$n]}
      $null=VerifyOwned
      AtomicManifest $raw $next
    } catch {
      # Roll back only if our config splice did not commit. Never recurse.
      if((Text $manifest) -ceq $raw){
        if($madeDest){foreach($n in $names){$f=Join-Path $dest $n;if([IO.File]::Exists($f) -and (Get-FileHash -LiteralPath $f).Hash -ceq $h[$n]){[IO.File]::Delete($f)}};if(@([IO.Directory]::GetFileSystemEntries($dest)).Count -eq 0){[IO.Directory]::Delete($dest)}}
        if($madeOwner){foreach($f in @($record,$backup)){if([IO.File]::Exists($f)){[IO.File]::Delete($f)}};if(@([IO.Directory]::GetFileSystemEntries($owner)).Count -eq 0){[IO.Directory]::Delete($owner)}}
        if($madeModules -and @([IO.Directory]::GetFileSystemEntries($modules)).Count -eq 0){[IO.Directory]::Delete($modules)}
      };throw
    }
    $state='enabled';$restart=$true
  }elseif($Mode -eq 'Remove' -and $state -eq 'enabled'){
    if((Digest $fmt.GetBytes($raw)) -ceq $proof.receipt.after){$next=$proof.before}
    else{
      # Preserve intervening edits. Refuse ambiguous/noncanonical bundle lists.
      $a=$patch.group;$r=[regex]::Replace($a.Value,',\s*"all-dsh-locator"','',1)
      if($r -ceq $a.Value){$r=[regex]::Replace($a.Value,'"all-dsh-locator"\s*,','',1)}
      $next=$raw.Remove($a.Index,$a.Length).Insert($a.Index,$r)
      if((CanonPatch $next).list -ccontains $pkg){Refuse 'files_changed'}
    }
    AtomicManifest $raw $next
    foreach($n in $names){[IO.File]::Delete((Join-Path $dest $n))}
    [IO.Directory]::Delete($dest);[IO.File]::Delete($record);[IO.File]::Delete($backup);[IO.Directory]::Delete($owner)
    $state='not-installed';$restart=$true
  }
  $code='ok'
}catch{
  if($code -eq 'install_failed' -or $code -eq 'files_changed' -or $code -eq 'conflict'){$state='conflict'}
}finally{if($ownsLock){$lock.Dispose();[IO.File]::Delete($lockPath)}}
Answer ($code -ceq 'ok')
if($code -cne 'ok'){exit 1}
