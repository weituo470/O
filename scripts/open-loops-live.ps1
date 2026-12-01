[CmdletBinding()]
param(
    [Parameter(Mandatory)][int]$OwnerPid,
    [Parameter(Mandatory)][long]$OwnerStartTicks,
    [Parameter(Mandatory)][string]$OwnerExe,
    [Parameter(Mandatory)][string]$DataDir,
    [Parameter(Mandatory)][string]$DesktopDir,
    [Parameter(Mandatory)][string]$AppRoot
)
# Temporary bridge for an OLD O main process only. No autostart, GUI, new grants or source refresh.
$ErrorActionPreference = 'Stop'
$owner = $null; $mutex = $null; $held = $false; $proc = $null; $code = 1
try {
    if ($OwnerPid -le 0 -or $OwnerStartTicks -le 0) { throw 'Invalid owner' }
    foreach ($p in @($OwnerExe,$DataDir,$DesktopDir,$AppRoot)) {
        if (-not [System.IO.Path]::IsPathFullyQualified($p) -or $p -notmatch '^[A-Za-z]:[\\/]') { throw 'Only absolute local paths are accepted' }
    }
    $owner = [System.Diagnostics.Process]::GetProcessById($OwnerPid)
    $null = $owner.Handle # Hold a handle to this actual process, not a PID to be polled by number.
    if ($owner.HasExited -or $owner.StartTime.ToUniversalTime().Ticks -ne $OwnerStartTicks -or
        -not [string]::Equals([IO.Path]::GetFullPath($OwnerExe),$owner.MainModule.FileName,[StringComparison]::OrdinalIgnoreCase)) { exit 2 }
    $dir = [IO.Path]::TrimEndingDirectorySeparator([IO.Path]::GetFullPath($DataDir)).ToUpperInvariant()
    $key = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([Text.Encoding]::UTF8.GetBytes($dir)))
    $mutex = [Threading.Mutex]::new($false,('Local\O-OpenLoops-Live-' + $key))
    try { $held = $mutex.WaitOne(0) } catch [Threading.AbandonedMutexException] { $held = $true }
    if (-not $held) { exit 3 }
    if ($owner.HasExited) { exit 2 }
    $psi = [Diagnostics.ProcessStartInfo]::new()
    $psi.FileName = (Get-Command node.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
    $psi.UseShellExecute = $false; $psi.CreateNoWindow = $true; $psi.WindowStyle = 'Hidden'
    $psi.RedirectStandardInput = $true
    $psi.StandardInputEncoding = [Text.UTF8Encoding]::new($false)
    $psi.ArgumentList.Add('--disable-warning=ExperimentalWarning')
    $psi.ArgumentList.Add((Join-Path $PSScriptRoot 'open-loops-live.mjs'))
    $null = $psi.Environment.Remove('NODE_OPTIONS'); $null = $psi.Environment.Remove('NODE_PATH')
    $proc = [Diagnostics.Process]::Start($psi)
    $proc.StandardInput.WriteLine((@{v=1;dataDir=$DataDir;desktopDir=$DesktopDir;appRoot=$AppRoot} | ConvertTo-Json -Compress))
    $proc.StandardInput.Flush()
    while (-not $owner.WaitForExit(200)) { if ($proc.HasExited) { break } }
    $proc.StandardInput.Close()
    if (-not $proc.WaitForExit(5000)) { $proc.Kill(); $proc.WaitForExit() }
    $code = $proc.ExitCode
} catch { [Console]::Error.WriteLine('O open-loop bridge could not start or its owner is no longer valid.') }
finally {
    if ($null -ne $proc) {
        try { $proc.StandardInput.Close() } catch {}
        try { if (-not $proc.HasExited -and -not $proc.WaitForExit(5000)) { $proc.Kill(); $proc.WaitForExit() } } catch {}
        $proc.Dispose()
    }
    if ($held) { $mutex.ReleaseMutex() }
    if ($null -ne $mutex) { $mutex.Dispose() }
    if ($null -ne $owner) { $owner.Dispose() }
}
exit $code
