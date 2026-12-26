[CmdletBinding()]
param(
    [string]$AppVersion = '0.3.6.20261227',
    [string]$BaseMcpVersion = '0.3.6'
)

$ErrorActionPreference = 'Stop'

$candidates = @(
    'C:\Program Files\Inno Setup 7\ISCC.exe',
    'C:\Program Files (x86)\Inno Setup 7\ISCC.exe',
    'C:\Program Files\Inno Setup 6\ISCC.exe',
    'C:\Program Files (x86)\Inno Setup 6\ISCC.exe',
    (Join-Path $env:LOCALAPPDATA 'Programs\Inno Setup 7\ISCC.exe'),
    (Join-Path $env:LOCALAPPDATA 'Programs\Inno Setup 6\ISCC.exe')
)

$iscc = $candidates | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
if (-not $iscc) {
    $cmd = Get-Command 'ISCC.exe' -ErrorAction SilentlyContinue
    if ($cmd) { $iscc = $cmd.Source }
}
if (-not $iscc) {
    throw 'Inno Setup compiler (ISCC.exe) not found. Install Inno Setup 6 or 7 first.'
}

$issPath = Join-Path $PSScriptRoot 'VibeBrowserMcpEnhanced.iss'
$distDir = Join-Path $PSScriptRoot 'dist'
New-Item -ItemType Directory -Force -Path $distDir | Out-Null

Write-Host "[1/2] Compiling Inno Setup installer using: $iscc"
& $iscc "/DAppVersion=$AppVersion" "/DBaseMcpVersion=$BaseMcpVersion" $issPath
if ($LASTEXITCODE -ne 0) {
    throw "ISCC.exe failed with exit code $LASTEXITCODE"
}

$exe = Join-Path $distDir "VibeBrowserMcpEnhanced-Setup-$BaseMcpVersion.exe"
if (-not (Test-Path -LiteralPath $exe)) {
    throw "Expected installer executable not found: $exe"
}

$hash = (Get-FileHash -LiteralPath $exe -Algorithm SHA256).Hash.ToLowerInvariant()
$bytes = (Get-Item -LiteralPath $exe).Length
$shaFile = Join-Path $distDir 'SHA256SUMS.txt'
"$hash  $(Split-Path -Leaf $exe)" | Set-Content -LiteralPath $shaFile -Encoding UTF8

Write-Host "[2/2] Built installer successfully:"
Write-Host "  File  : $exe"
Write-Host "  Bytes : $bytes"
Write-Host "  SHA256: $hash"
Write-Host "  Sums  : $shaFile"
