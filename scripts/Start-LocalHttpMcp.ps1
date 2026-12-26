param(
  [string]$InstallDir = "$env:LOCALAPPDATA\vibe-browser-mcp-enhanced",
  [string]$BindHost = "127.0.0.1",
  [int]$Port = 8788,
  [string]$Path = "/mcp",
  [string]$AllowHost = "127.0.0.1",
  [ValidateSet("enabled", "fallback", "disabled")]
  [string]$LocalSearchMode = "enabled",
  [string]$AuthToken = "",
  [switch]$SkipIntegrityCheck
)
$ErrorActionPreference = "Stop"

# Prefer standalone runtime ($InstallDir\dist\cli.js); fall back to legacy overlay layout.
$standaloneCli = Join-Path $InstallDir "dist\cli.js"
$legacyCli     = Join-Path $InstallDir "node_modules\@vibebrowser\mcp\dist\cli.js"

if (Test-Path -LiteralPath $standaloneCli) {
  $cli = $standaloneCli
  $distDir = Split-Path -Parent $cli
  $manifestPath = Join-Path $distDir "runtime-manifest.json"
  $runtimeMode = "standalone"
} elseif (Test-Path -LiteralPath $legacyCli) {
  $cli = $legacyCli
  $distDir = Split-Path -Parent $cli
  $manifestPath = Join-Path $distDir "overlay-manifest.json"
  $runtimeMode = "legacy-overlay"
} else {
  throw "Vibe Browser MCP Enhanced CLI not found under $InstallDir. Run scripts\install-overlay.ps1 first."
}

# Startup SHA-256 integrity verification (detects accidental overwrites by upstream updates).
if (-not $SkipIntegrityCheck -and (Test-Path -LiteralPath $manifestPath)) {
  $manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
  $coreNames = @('cli.js', 'server.js', 'connection.js', 'relay.js', 'tab-ledger.mjs', 'local-auth.mjs')
  $mismatches = @()
  foreach ($name in $coreNames) {
    $entry = $manifest.files | Where-Object { $_.name -eq $name } | Select-Object -First 1
    if (-not $entry) { continue }
    $filePath = Join-Path $distDir $name
    if (-not (Test-Path -LiteralPath $filePath)) {
      $mismatches += "$name (missing)"
      continue
    }
    $actual = (Get-FileHash -LiteralPath $filePath -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($actual -ne ([string]$entry.sha256).ToLowerInvariant()) {
      $mismatches += "$name (sha256 mismatch)"
    }
  }
  if ($mismatches.Count -gt 0) {
    throw "Runtime integrity check FAILED for: $($mismatches -join ', '). Re-run scripts\install-overlay.ps1 to restore enhanced files (or pass -SkipIntegrityCheck to bypass)."
  }
}

$env:VIBE_LOCAL_SEARCH_MODE = $LocalSearchMode
$authLabel = "loopback_open"
if ($AuthToken -and $AuthToken.Trim().Length -gt 0) {
  $env:VIBE_LOCAL_AUTH_TOKEN = $AuthToken.Trim()
  $authLabel = "bearer_required"
} elseif ($env:VIBE_LOCAL_AUTH_TOKEN -and $env:VIBE_LOCAL_AUTH_TOKEN.Trim().Length -gt 0) {
  $authLabel = "bearer_required"
}
Write-Host "Starting Vibe Browser MCP Enhanced HTTP server on http://${BindHost}:${Port}${Path} (mode=$runtimeMode, VIBE_LOCAL_SEARCH_MODE=$LocalSearchMode, localAuth=$authLabel)"
& node $cli start `
  --transport http `
  --host $BindHost `
  --http-port $Port `
  --http-path $Path `
  --allow-host $AllowHost
