#requires -Version 7.0
[CmdletBinding()]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if (-not $IsWindows) { throw 'O local release installation requires Windows.' }

function Get-PlainEntry([string]$Path, [bool]$Directory) {
    $item = Get-Item -LiteralPath $Path -Force
    if ($item.PSIsContainer -ne $Directory -or
        ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw "Unexpected or linked path: $Path"
    }
    return $item
}

function New-PlainDirectory([string]$Path) {
    if (-not (Test-Path -LiteralPath $Path)) {
        [void][IO.Directory]::CreateDirectory($Path)
    }
    [void](Get-PlainEntry $Path $true)
    return $Path
}

function Get-ChildPath([string]$Parent, [string]$Child) {
    $base = [IO.Path]::GetFullPath($Parent).TrimEnd('\') + '\'
    $path = [IO.Path]::GetFullPath([IO.Path]::Combine($base, $Child))
    if (-not $path.StartsWith($base, [StringComparison]::OrdinalIgnoreCase) -or $path.Length -le $base.Length) {
        throw 'Path escapes the release directory.'
    }
    return $path
}

function Assert-InstalledPayload([string]$VersionDir, [string]$Version) {
    $file = Get-PlainEntry (Join-Path $VersionDir 'O.exe') $false
    $manifest = Get-Content -LiteralPath (Join-Path $VersionDir 'resources/app/package.json') -Raw | ConvertFrom-Json
    if ($manifest.name -ne 'o-desktop' -or $manifest.productName -ne 'O' -or $manifest.version -ne $Version) {
        throw 'The installed application manifest does not match the release.'
    }
    foreach ($mainFile in @('resources/app/dist/desktop/main/index.mjs','resources/app/dist/renderer/index.html','resources.pak')) {
        [void](Get-PlainEntry (Join-Path $VersionDir $mainFile) $false)
    }
    return $file.FullName
}

$releaseDir = Join-Path (Split-Path -Parent $PSScriptRoot) 'release'
[void](Get-PlainEntry $releaseDir $true)
$m = Get-Content -LiteralPath (Join-Path $releaseDir 'LATEST.json') -Raw | ConvertFrom-Json
$shape = [regex]::Match($m.name, '^O-(?<v>[0-9]+\.[0-9]+\.[0-9]+)-win-(?<arch>x64|arm64)-[a-f0-9]{10}$')
if (-not $shape.Success -or $m.sha256 -notmatch '^[a-f0-9]{64}$' -or
    $m.version -ne $shape.Groups['v'].Value -or $m.architecture -ne $shape.Groups['arch'].Value) {
    throw 'Invalid O release manifest.'
}
if ($m.architecture -ne [Runtime.InteropServices.RuntimeInformation]::OSArchitecture.ToString().ToLowerInvariant()) {
    throw 'The release architecture does not match this Windows installation.'
}
$zip = (Get-PlainEntry (Get-ChildPath $releaseDir ($m.name + '.zip')) $false).FullName
$desktop = [Environment]::GetFolderPath('DesktopDirectory')
$local = [Environment]::GetFolderPath('LocalApplicationData')
if (-not $desktop -or -not $local -or -not (Test-Path -LiteralPath $desktop -PathType Container)) {
    throw 'Could not resolve the current user Desktop or LocalAppData.'
}
$tracked = 'O - managed local release'
$linkPath = Join-Path $desktop 'O.lnk'
$shell = New-Object -ComObject WScript.Shell
if (Test-Path -LiteralPath $linkPath) {
    [void](Get-PlainEntry $linkPath $false)
    if ($shell.CreateShortcut($linkPath).Description -cne $tracked) {
        throw 'An unmanaged O.lnk already exists; leaving it unchanged.'
    }
}

# Hold the exact file open while checking its SHA-256 and unpacking; no download.
$stream = [IO.File]::Open($zip, 'Open', 'Read', 'Read')
$ready = $false
$installed = $null
try {
    if ((Get-FileHash -InputStream $stream -Algorithm SHA256).Hash -ine $m.sha256) {
        throw 'Release SHA-256 mismatch; nothing installed or switched.'
    }
    $stream.Position = 0
    $programs = New-PlainDirectory (Join-Path $local 'Programs')
    $program = New-PlainDirectory (Join-Path $programs 'ALL')
    $versions = New-PlainDirectory (Join-Path $program 'versions')
    $versionDir = Get-ChildPath $versions $m.name
    $archive = [IO.Compression.ZipArchive]::new($stream, [IO.Compression.ZipArchiveMode]::Read, $true)
    try {
        $binary = $archive.GetEntry($m.name + '/O.exe')
        if (-not $binary -or $binary.Length -le 0) { throw 'O.exe is missing from the release archive.' }
        $binaryStream = $binary.Open()
        try { $exeHash = (Get-FileHash -InputStream $binaryStream -Algorithm SHA256).Hash }
        finally { $binaryStream.Dispose() }
        if (Test-Path -LiteralPath $versionDir) {
            [void](Get-PlainEntry $versionDir $true)
            $receiptPath = Join-Path $versionDir 'all-release.json'
            [void](Get-PlainEntry $receiptPath $false)
            $receipt = Get-Content -LiteralPath $receiptPath -Raw | ConvertFrom-Json
            if ($receipt.sha256 -ine $m.sha256) { throw 'Existing version has a different release checksum.' }
            $installed = Assert-InstalledPayload $versionDir $m.version
            if ((Get-FileHash -LiteralPath $installed -Algorithm SHA256).Hash -ine $exeHash) {
                throw 'Existing O.exe does not match the release.'
            }
        } else {
            $stage = Get-ChildPath $versions ('_staging-' + [Guid]::NewGuid().ToString('N'))
            [void][IO.Directory]::CreateDirectory($stage)
            $prefix = $m.name + '/'
            $entries = $archive.Entries
            if ($entries.Count -gt 4096) { throw 'Release exceeds the archive entry limit.' }
            $size = [long]0
            foreach ($entry in $entries) {
                $key = $entry.FullName
                if ($key -ceq $prefix) { continue }
                if (-not $key.StartsWith($prefix, [StringComparison]::Ordinal)) { throw 'Unexpected archive root.' }
                $rel = $key.Substring($prefix.Length).TrimEnd('/')
                if (-not $rel -or ($key -match '[\\:\x00-\x1f]' ) -or
                    ((($entry.ExternalAttributes -shr 16) -band 0xF000) -eq 0xA000)) {
                    throw 'Unsupported archive path or link.'
                }
                foreach ($part in ($rel -split '/')) {
                    if (-not $part -or $part.EndsWith('.') -or $part.EndsWith(' ') -or
                        $part -match '[<>|?*"]|^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\.|$)') {
                        throw 'Invalid Windows archive entry.'
                    }
                }
                $dest = Get-ChildPath $stage $rel
                if ($key.EndsWith('/')) {
                    [void][IO.Directory]::CreateDirectory($dest)
                    continue
                }
                $size += $entry.Length
                if ($size -gt 1536MB) { throw 'Release exceeds the archive size limit.' }
                [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($dest))
                [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $dest, $false)
            }
            $candidate = Assert-InstalledPayload $stage $m.version
            if ((Get-FileHash -LiteralPath $candidate -Algorithm SHA256).Hash -ine $exeHash) {
                throw 'Staged O.exe failed verification.'
            }
            [pscustomobject]@{ name=$m.name; version=$m.version; sha256=$m.sha256; exeSha256=$exeHash } |
                ConvertTo-Json | Set-Content -LiteralPath (Join-Path $stage 'all-release.json') -Encoding utf8
            $verifiedStage = (Resolve-Path -LiteralPath $stage).ProviderPath
            if ((Split-Path -Parent $verifiedStage) -ine $versions -or
                (Split-Path -Parent $versionDir) -ine $versions -or (Test-Path -LiteralPath $versionDir)) {
                throw 'Unsafe or already occupied version destination.'
            }
            Move-Item -LiteralPath $verifiedStage -Destination $versionDir
            $installed = Assert-InstalledPayload $versionDir $m.version
        }
    } finally { $archive.Dispose() }

    $link = $shell.CreateShortcut($linkPath)
    $link.TargetPath = $installed
    $link.WorkingDirectory = $versionDir
    $link.Description = $tracked
    $link.IconLocation = "$installed,0"
    $link.Arguments = ''
    $link.Save()
    $saved = $shell.CreateShortcut($linkPath)
    if ($saved.TargetPath -ine $installed -or $saved.Arguments -ne '' -or $saved.Description -cne $tracked) {
        throw 'Saved Desktop shortcut could not be verified.'
    }
    $ready = $true
} finally { $stream.Dispose() }

if ($ready) {
    # Retire only the old shortcut that this installer actually managed. Keep
    # the executable, bridges and existing user-data location for compatibility.
    $legacyLink = Join-Path $desktop 'ALL.lnk'
    try {
        if (Test-Path -LiteralPath $legacyLink) {
            $null = Get-PlainEntry $legacyLink $false
            $legacy = $shell.CreateShortcut($legacyLink)
            $legacyTarget = [IO.Path]::GetFullPath($legacy.TargetPath)
            $legacyRelease = Split-Path -Parent $legacyTarget
            if ($legacy.Description -ceq 'ALL - managed local release' -and $legacy.Arguments -ceq '' -and
                (Split-Path -Parent $legacyRelease) -ieq $versions -and
                (Split-Path -Leaf $legacyRelease) -match '^ALL-\d+\.\d+\.\d+-win-(x64|arm64)-[a-f0-9]{10}$' -and
                (Split-Path -Leaf $legacyTarget) -ieq 'ALL.exe') {
                $keep = New-PlainDirectory (Join-Path $program 'shortcut-backups')
                $retired = Get-ChildPath $keep ('ALL-' + [Guid]::NewGuid().ToString('N') + '.lnk')
                Move-Item -LiteralPath $legacyLink -Destination $retired
            }
        }
    } catch { Write-Warning 'The old ALL shortcut could not be archived safely; it was not removed.' }
    try {
        $renderer=Join-Path (Split-Path -Parent $installed) 'resources/app/dist/renderer'
        & (Join-Path $PSScriptRoot 'provider-marks.ps1') -Renderer $renderer | Out-Null
    } catch { Write-Warning 'Optional local app icons unavailable. O uses provider abbreviations.' }
    [pscustomobject]@{ Version=$m.version; Release=$m.name; Executable=$installed; Shortcut=$linkPath; Sha256=$m.sha256 }
}
