param(
  [string]$InstallDir = "$env:LOCALAPPDATA\vibe-browser-mcp-enhanced",
  [string]$BaseVersion = "0.3.6",
  [switch]$Force
)
$ErrorActionPreference = "Stop"

Write-Host "[1/3] Preparing install directory: $InstallDir"
New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null

$pkgJson = Join-Path $InstallDir "package.json"
if (-not (Test-Path $pkgJson)) {
  @"
{
  "name": "vibe-browser-mcp-enhanced-runtime",
  "version": "1.0.0",
  "private": true,
  "dependencies": {
    "@vibebrowser/mcp": "$BaseVersion"
  }
}
"@ | Set-Content -Path $pkgJson -Encoding UTF8
}

Write-Host "[2/3] Installing upstream @vibebrowser/mcp@$BaseVersion..."
Push-Location $InstallDir
try {
  npm install --no-audit --no-fund
} finally {
  Pop-Location
}

$targetDist = Join-Path $InstallDir "node_modules\@vibebrowser\mcp\dist"
if (-not (Test-Path $targetDist)) {
  throw "Expected dist directory not found: $targetDist"
}

$installedPkgPath = Join-Path $InstallDir "node_modules\@vibebrowser\mcp\package.json"
if (Test-Path $installedPkgPath) {
  $installedPkg = Get-Content -LiteralPath $installedPkgPath -Raw | ConvertFrom-Json
  if (-not $Force -and $installedPkg.version -ne $BaseVersion) {
    throw "Upstream version mismatch: installed=$($installedPkg.version) expected=$BaseVersion. Re-run with -Force to override."
  }
}

$repoRoot = Split-Path -Parent $PSScriptRoot
$overlayDist = Join-Path $repoRoot "overlay\dist"

Write-Host "[3/3] Applying enhanced overlay from $overlayDist..."
$overlayFiles = @(Get-ChildItem -LiteralPath $overlayDist -File | Sort-Object Name)
Copy-Item -Path (Join-Path $overlayDist "*") -Destination $targetDist -Force

$manifestFiles = @(foreach ($f in $overlayFiles) {
  $destFile = Join-Path $targetDist $f.Name
  [ordered]@{
    name   = $f.Name
    sha256 = (Get-FileHash -LiteralPath $destFile -Algorithm SHA256).Hash.ToLowerInvariant()
    bytes  = (Get-Item -LiteralPath $destFile).Length
  }
})
$manifest = [ordered]@{
  appliedAt   = (Get-Date).ToUniversalTime().ToString('o')
  baseVersion = $BaseVersion
  files       = $manifestFiles
}
$manifestPath = Join-Path $targetDist "overlay-manifest.json"
[IO.File]::WriteAllText($manifestPath, ($manifest | ConvertTo-Json -Depth 4), [Text.UTF8Encoding]::new($false))
Write-Host "Wrote overlay manifest: $manifestPath ($($manifestFiles.Count) files)"

Write-Host ""
Write-Host "Done! Start local HTTP MCP with:"
Write-Host "  powershell -ExecutionPolicy Bypass -File `"$PSScriptRoot\Start-LocalHttpMcp.ps1`" -InstallDir `"$InstallDir`""
