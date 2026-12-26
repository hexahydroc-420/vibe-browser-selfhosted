param(
  [string]$InstallDir = "$env:LOCALAPPDATA\vibe-browser-mcp-enhanced",
  [string]$BindHost = "127.0.0.1",
  [int]$Port = 8788,
  [string]$Path = "/mcp",
  [string]$AllowHost = "127.0.0.1",
  [ValidateSet("enabled", "fallback", "disabled")]
  [string]$LocalSearchMode = "enabled"
)
$ErrorActionPreference = "Stop"

$cli = Join-Path $InstallDir "node_modules\@vibebrowser\mcp\dist\cli.js"
if (-not (Test-Path $cli)) {
  throw "Vibe MCP CLI not found at $cli. Run scripts\install-overlay.ps1 first."
}

$env:VIBE_LOCAL_SEARCH_MODE = $LocalSearchMode
Write-Host "Starting Vibe Browser MCP Enhanced HTTP server on http://${BindHost}:${Port}${Path} (VIBE_LOCAL_SEARCH_MODE=$LocalSearchMode)"
& node $cli start `
  --transport http `
  --host $BindHost `
  --http-port $Port `
  --http-path $Path `
  --allow-host $AllowHost
