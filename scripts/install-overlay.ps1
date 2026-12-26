param(
  [string]$InstallDir = "$env:LOCALAPPDATA\vibe-browser-mcp-enhanced",
  [string]$BaseVersion = "0.3.6"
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

$repoRoot = Split-Path -Parent $PSScriptRoot
$overlayDist = Join-Path $repoRoot "overlay\dist"

Write-Host "[3/3] Applying sanitized custom overlay from $overlayDist..."
Copy-Item -Path (Join-Path $overlayDist "*") -Destination $targetDist -Force

Write-Host ""
Write-Host "Done! Start local HTTP MCP with:"
Write-Host "  powershell -ExecutionPolicy Bypass -File `"$PSScriptRoot\Start-LocalHttpMcp.ps1`" -InstallDir `"$InstallDir`""
