param(
  [string]$InstallDir = "$env:LOCALAPPDATA\vibe-browser-mcp-enhanced",
  [string]$BaseVersion = "0.3.6",
  [switch]$LegacyOverlay,
  [switch]$Force
)
$ErrorActionPreference = "Stop"

$repoRoot = Split-Path -Parent $PSScriptRoot
$overlayDist = Join-Path $repoRoot "overlay\dist"

function Get-Sha256Lower([string]$FilePath) {
  $sha = [System.Security.Cryptography.SHA256]::Create()
  try {
    $stream = [System.IO.File]::OpenRead($FilePath)
    try {
      $bytes = $sha.ComputeHash($stream)
      return ([System.BitConverter]::ToString($bytes) -replace '-', '').ToLowerInvariant()
    } finally {
      $stream.Dispose()
    }
  } finally {
    $sha.Dispose()
  }
}

Write-Host "[1/3] Preparing install directory: $InstallDir"
New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null

if ($LegacyOverlay) {
  Write-Host "Mode: LEGACY OVERLAY (overwrites node_modules\@vibebrowser\mcp@$BaseVersion)"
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
    if ($LASTEXITCODE -ne 0) { throw "npm install failed with exit code $LASTEXITCODE" }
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

  Write-Host "[3/3] Applying enhanced overlay from $overlayDist..."
  $overlayFiles = @(Get-ChildItem -LiteralPath $overlayDist -File | Sort-Object Name)
  Copy-Item -Path (Join-Path $overlayDist "*") -Destination $targetDist -Recurse -Force

  $manifestFiles = @(foreach ($f in $overlayFiles) {
    $destFile = Join-Path $targetDist $f.Name
    [ordered]@{
      name   = $f.Name
      sha256 = (Get-Sha256Lower $destFile)
      bytes  = (Get-Item -LiteralPath $destFile).Length
    }
  })
  $manifest = [ordered]@{
    mode        = "legacy-overlay"
    appliedAt   = (Get-Date).ToUniversalTime().ToString('o')
    baseVersion = $BaseVersion
    files       = $manifestFiles
  }
  $manifestPath = Join-Path $targetDist "overlay-manifest.json"
  [IO.File]::WriteAllText($manifestPath, ($manifest | ConvertTo-Json -Depth 4), [Text.UTF8Encoding]::new($false))
  Write-Host "Wrote overlay manifest: $manifestPath ($($manifestFiles.Count) files)"
} else {
  Write-Host "Mode: STANDALONE PACKAGE (no @vibebrowser/mcp overwrite conflict)"
  $targetDist = Join-Path $InstallDir "dist"
  New-Item -ItemType Directory -Force -Path $targetDist | Out-Null

  $pkgSrc = Join-Path $repoRoot "package.json"
  $pkgVersion = "$BaseVersion-enhanced"
  if (Test-Path -LiteralPath $pkgSrc) {
    $srcObj = Get-Content -LiteralPath $pkgSrc -Raw | ConvertFrom-Json
    if ($srcObj.version) { $pkgVersion = [string]$srcObj.version }
  }

  $standalonePkg = [ordered]@{
    name         = "vibe-browser-mcp-enhanced"
    version      = $pkgVersion
    type         = "module"
    private      = $true
    license      = "Apache-2.0"
    main         = "./dist/index.js"
    bin          = [ordered]@{
      "vibe-browser-mcp-enhanced" = "./dist/cli.js"
      "vibe-browser-cli"          = "./dist/browser-main.js"
    }
    engines      = [ordered]@{ node = ">=20.0.0" }
    dependencies = [ordered]@{
      "@modelcontextprotocol/sdk" = "^1.0.0"
      "commander"                 = "^12.0.0"
      "ws"                        = "^8.18.0"
    }
  }
  [IO.File]::WriteAllText((Join-Path $InstallDir "package.json"), ($standalonePkg | ConvertTo-Json -Depth 4), [Text.UTF8Encoding]::new($false))

  Write-Host "[2/3] Installing standalone runtime dependencies (no @vibebrowser/mcp)..."
  Push-Location $InstallDir
  try {
    & npm install --omit=dev --no-audit --no-fund
    if ($LASTEXITCODE -ne 0) { throw "npm install failed with exit code $LASTEXITCODE" }
  } finally {
    Pop-Location
  }

  Write-Host "[3/3] Copying standalone runtime files from $overlayDist..."
  $runtimeFiles = @(Get-ChildItem -LiteralPath $overlayDist -File | Sort-Object Name)
  Copy-Item -Path (Join-Path $overlayDist "*") -Destination $targetDist -Recurse -Force

  $manifestFiles = @(foreach ($f in $runtimeFiles) {
    $destFile = Join-Path $targetDist $f.Name
    [ordered]@{
      name   = $f.Name
      sha256 = (Get-Sha256Lower $destFile)
      bytes  = (Get-Item -LiteralPath $destFile).Length
    }
  })
  $manifest = [ordered]@{
    mode        = "standalone"
    appliedAt   = (Get-Date).ToUniversalTime().ToString('o')
    baseVersion = $BaseVersion
    version     = $pkgVersion
    files       = $manifestFiles
  }
  $manifestPath = Join-Path $targetDist "runtime-manifest.json"
  [IO.File]::WriteAllText($manifestPath, ($manifest | ConvertTo-Json -Depth 4), [Text.UTF8Encoding]::new($false))
  Write-Host "Wrote runtime manifest: $manifestPath ($($manifestFiles.Count) files)"
}

Write-Host ""
Write-Host "Done! Start local HTTP MCP with:"
Write-Host "  powershell -ExecutionPolicy Bypass -File `"$PSScriptRoot\Start-LocalHttpMcp.ps1`" -InstallDir `"$InstallDir`""
