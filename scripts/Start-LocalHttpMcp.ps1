param(
  [string]$InstallDir = "$env:LOCALAPPDATA\vibe-browser-selfhosted",
  [string]$BindHost = "127.0.0.1",
  [int]$Port = 8788,
  [string]$Path = "/mcp",
  [string]$AllowHost = "127.0.0.1"
)
$ErrorActionPreference = "Stop"

$cli = Join-Path $InstallDir "node_modules\@vibebrowser\mcp\dist\cli.js"
if (-not (Test-Path $cli)) {
  throw "Vibe MCP CLI not found at $cli. Run scripts\install-overlay.ps1 first."
}

Write-Host "Starting self-hosted Vibe Browser HTTP MCP on http://${BindHost}:${Port}${Path}"
& node $cli start `
  --transport http `
  --host $BindHost `
  --http-port $Port `
  --http-path $Path `
  --allow-host $AllowHost
