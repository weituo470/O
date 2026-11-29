#requires -Version 7.0
[CmdletBinding()]
param([Parameter(Mandatory=$true)][string]$Renderer,[switch]$Synthetic)

# No HTTP, registry writes, Chat logs, credential stores, arbitrary source paths,
# or execution of third-party binaries. Icons are machine-local display caches.
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if (-not $IsWindows) { throw 'Windows is required.' }
$local = [Environment]::GetFolderPath('LocalApplicationData')
$work = [IO.Path]::GetFullPath((Split-Path -Parent $PSScriptRoot))
$target = [IO.Path]::GetFullPath($Renderer).TrimEnd('\')
$installedPrefix = [Regex]::Escape((Join-Path $local 'Programs\ALL\versions\'))
$installed = $target -match ('^'+$installedPrefix+'(?:ALL|O)-\d+\.\d+\.\d+-win-(?:x64|arm64)-[a-f0-9]{10}\\resources\\app\\dist\\renderer$')
$preview = $target.StartsWith((Join-Path $work '.local\'),[StringComparison]::OrdinalIgnoreCase) -and (Split-Path $target -Leaf) -eq 'renderer'
if ((-not $installed -and -not $preview) -or ($Synthetic -and -not $preview)) {
    throw 'Target must be a managed version renderer or an isolated .local preview. Not source, dist or a redistributable archive.'
}
function Plain([string]$Path,[bool]$Directory){
    $p=[IO.Path]::GetFullPath($Path)
    if ($p -notmatch '^[A-Za-z]:\\') {throw 'Not a local path.'}
    $current = [IO.Path]::GetPathRoot($p)
    $pieces=$p.Substring($current.Length).Split('\',[StringSplitOptions]::RemoveEmptyEntries)
    for ($i=0;$i -lt $pieces.Length;$i++) {
        $current=Join-Path $current $pieces[$i]
        $attrs=[IO.File]::GetAttributes($current)
        if (($attrs -band [IO.FileAttributes]::ReparsePoint) -or ((($attrs -band [IO.FileAttributes]::Directory) -ne 0) -ne ($i -lt $pieces.Length-1 -or $Directory))) {
            throw 'Unexpected type, junction or symbolic link.'
        }
    }
    return $p
}
$null = Plain $target $true
$null = Plain (Join-Path $target 'index.html') $false
$folder = Join-Path $target 'provider-marks'
if (-not [IO.Directory]::Exists($folder)) { [void][IO.Directory]::CreateDirectory($folder) }
$null = Plain $folder $true
Add-Type -AssemblyName System.Drawing
function CodexLogo([string]$Base){
    # The current OpenAI.Codex Windows package's tile is the unified ChatGPT tile.
    # Prefer the *distinct Codex* mark bundled in that same signed package.
    # Only read the ASAR JSON directory and this one PNG. Never execute an app script.
    $asar=Plain (Join-Path $Base 'app\resources\app.asar') $false
    $br=[IO.BinaryReader]::new([IO.File]::Open($asar,'Open','Read','Read'))
    try {
        if($br.ReadUInt32() -ne 4){return $null}
        $table=$br.ReadUInt32();$pickle=$br.ReadUInt32();$len=$br.ReadUInt32()
        if ($len -le 0 -or $len -gt 8MB -or $table -ne $pickle+4 -or $table -lt $len+8 -or $table -gt $len+11 -or $table+8L -ge $br.BaseStream.Length){return $null}
        $json=[Text.UTF8Encoding]::new($false,$true).GetString($br.ReadBytes($len))
        $header=ConvertFrom-Json -InputObject $json -AsHashtable -Depth 80
        $assets=$header['files']['webview']['files']['assets']['files']
        $names=@($assets.Keys | Where-Object {$_ -cmatch '^codex-app-ga-logo\.[a-f0-9]{8,32}\.png$'})
        if($names.Count -ne 1){return $null}
        $asset=$assets[$names[0]]
        if($asset.Contains('link') -or $asset.Contains('unpacked') -or [long]$asset['size'] -le 0 -or [long]$asset['size'] -gt 1MB){return $null}
        $at=8L+$table+[long]$asset['offset'];$size=[int]$asset['size']
        if($at -lt $table+8L -or $at+$size -gt $br.BaseStream.Length){return $null}
        $br.BaseStream.Position=$at
        $png=$br.ReadBytes($size)
        if($png.Length -ne $size){return $null}
        if($asset.Contains('integrity') -and ($asset['integrity']['algorithm'] -ne 'SHA256' -or $asset['integrity']['hash'] -ine [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($png)))){return $null}
        return ,$png
    }finally{$br.Dispose()}
}
function Raster([string]$Provider) {
    $bytes=$null
    if ($Synthetic) {
        # Test material only. Obviously not a vendor mark. Never generated for real installs.
        $bmp = [Drawing.Bitmap]::new(32,32)
        $gr = [Drawing.Graphics]::FromImage($bmp)
        try { $gr.Clear([Drawing.Color]::FromArgb(140,161,197));$gr.FillRectangle([Drawing.Brushes]::Navy,8,8,16,16) }
        finally {$gr.Dispose()}
        return $bmp
    }
    if ($Provider -in 'codex','claude') {
        $app=if($Provider -eq 'codex'){'OpenAI.Codex'}else{'Claude'}
        $family=if($Provider -eq 'codex'){'OpenAI.Codex_2p2nqsd0c76g0'}else{'Claude_pzs8sxrjxfjjc'}
        $pkg=Get-AppxPackage -Name $app -ErrorAction Stop | Where-Object {$_.PackageFamilyName -eq $family} |
            Sort-Object { [version]$_.Version } -Descending | Select-Object -First 1
        if (!$pkg) {return $null}
        if($Provider -eq 'codex'){try{ $bytes=CodexLogo $pkg.InstallLocation }catch{$bytes=$null}}
        # Fixed allowlist. Avoid compositing package plates or scaling with CSS colour filters.
        $base=Join-Path $pkg.InstallLocation 'Assets'
        foreach($variant in 'Square44x44Logo.targetsize-48_altform-lightunplated.png','Square44x44Logo.targetsize-48.png','Square44x44Logo.png'){
            $file=Join-Path $base $variant
            if ([IO.File]::Exists($file)){break}
        }
    } elseif($Provider -eq 'dsh'){
        $file=Join-Path $local 'Programs\DeepSeek Harness\resources\icon.png'
    } else {
        $binary=if ($Provider -eq 'grokbot'){'Programs\Grok Bot\Grok Bot.exe'}else{'Programs\antigravity\Antigravity.exe'}
        $exe=Plain (Join-Path $local $binary) $false
        $info=[Diagnostics.FileVersionInfo]::GetVersionInfo($exe)
        if(($Provider -eq 'grokbot' -and ($info.ProductName -ne 'Grok Bot' -or $info.CompanyName -notmatch 'SpaceX|Anysphere|xAI')) -or
           ($Provider -eq 'antigravity' -and ($info.ProductName -notmatch '^Antigravity$' -or $info.CompanyName -ne 'Google'))) {return $null}
        # Executable is not launched. Icon.ExtractAssociatedIcon reads the application resource.
        $ico=[Drawing.Icon]::ExtractAssociatedIcon($exe)
        if(!$ico){return $null}
        try{return $ico.ToBitmap()}finally{$ico.Dispose()}
    }
    if($null -ne $bytes){$stream=[IO.MemoryStream]::new([byte[]]$bytes,$false)}
    else{$file=Plain $file $false;$stream=[IO.File]::Open($file,'Open','Read','Read')}
    try{
        if ($stream.Length -lt 24 -or $stream.Length -gt 4MB) {return $null}
        $header = [byte[]]::new(24)
        if($stream.Read($header,0,24) -ne 24 -or [BitConverter]::ToString($header,0,8) -ne '89-50-4E-47-0D-0A-1A-0A'){return $null}
        # First chunk must be PNG IHDR. Limit decoded pixel dimensions before invoking a decoder.
        if ([Text.Encoding]::ASCII.GetString($header,12,4) -ne 'IHDR'){return $null}
        foreach($offset in 16,20){
            $size=[Net.IPAddress]::NetworkToHostOrder([BitConverter]::ToInt32($header,$offset))
            if ($size -lt 1 -or $size -gt 2048){return $null}
        }
        $stream.Position=0
        $img=[Drawing.Image]::FromStream($stream,$false,$true)
        try{return [Drawing.Bitmap]::new($img)}finally{$img.Dispose()}
    }finally{$stream.Dispose()}
}
foreach($provider in 'codex','dsh','grokbot','antigravity','claude') {
    try {
        $dst=Join-Path $folder ($provider+'.png')
        $null=Plain $folder $true
        $img=Raster $provider
        if(!$img){continue}
        try{
            # Make no changes to the colours or proportions. GDI+ emits metadata-free PNG.
            $scale=[Math]::Min(1.0,64.0/[Math]::Max($img.Width,$img.Height))
            $bmp=[Drawing.Bitmap]::new([int][Math]::Max(1,[Math]::Round($img.Width*$scale)),[int][Math]::Max(1,[Math]::Round($img.Height*$scale)))
            $temp=Join-Path $folder ('.mark-'+[guid]::NewGuid().ToString('N')+'.tmp')
            try{
                $g=[Drawing.Graphics]::FromImage($bmp)
                try{$g.InterpolationMode='HighQualityBicubic';$g.DrawImage($img,0,0,$bmp.Width,$bmp.Height)}finally{$g.Dispose()}
                $dstStream=[IO.File]::Open($temp,'CreateNew','Write','None')
                try{$bmp.Save($dstStream,[Drawing.Imaging.ImageFormat]::Png);$dstStream.Flush($true)}finally{$dstStream.Dispose()}
                $null=Plain $folder $true
                if ([IO.File]::Exists($dst)){ $null=Plain $dst $false }
                [IO.File]::Move((Plain $temp $false),$dst,$true)
            }finally{
                $bmp.Dispose()
                if([IO.File]::Exists($temp)){[IO.File]::Delete((Plain $temp $false))}
            }
        }finally{$img.Dispose()}
        Write-Output $provider
    }catch{
        # A missing/uninstalled product must not prevent installing or starting ALL.
        Write-Verbose ('Provider artwork unavailable: '+$provider+'. '+$_.Exception.Message)
    }
}
