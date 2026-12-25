<#
.SYNOPSIS
  Securely stores optional Keenable, TinyFish, and Internet Archive (Wayback SPN2) API keys
  in a local per-user secrets file (default: %USERPROFILE%\.config\vibe-browser\research-providers.json)
  with NTFS ACL locked to the current user.
#>
param(
  [string]$SecretsFile = $(if ($env:VIBE_RESEARCH_SECRETS_FILE) { $env:VIBE_RESEARCH_SECRETS_FILE } else { Join-Path $env:USERPROFILE '.config\vibe-browser\research-providers.json' })
)
$ErrorActionPreference = 'Stop'
$secretsDir = Split-Path -Parent $SecretsFile
if (-not (Test-Path $secretsDir)) {
  New-Item -ItemType Directory -Path $secretsDir -Force | Out-Null
}

function Read-PlainFromSecure([string]$Prompt) {
  $sec = Read-Host -Prompt $Prompt -AsSecureString
  if (-not $sec -or $sec.Length -eq 0) { return '' }
  $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec)
  try { return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr).Trim() }
  finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }
}

$existing = @{}
if (Test-Path $SecretsFile) {
  try {
    $parsed = Get-Content $SecretsFile -Raw | ConvertFrom-Json
    if ($parsed.keenableApiKey) { $existing.keenableApiKey = [string]$parsed.keenableApiKey }
    if ($parsed.tinyfishApiKey) { $existing.tinyfishApiKey = [string]$parsed.tinyfishApiKey }
    if ($parsed.iaAccessKey) { $existing.iaAccessKey = [string]$parsed.iaAccessKey }
    if ($parsed.iaSecretKey) { $existing.iaSecretKey = [string]$parsed.iaSecretKey }
  } catch {
    Write-Warning 'Existing research-providers.json could not be parsed; starting with empty key map.'
  }
}

$k = Read-PlainFromSecure 'Optional Keenable API key (Enter to keep/skip)'
$t = Read-PlainFromSecure 'Optional TinyFish API key (Enter to keep/skip)'
$iaA = Read-PlainFromSecure 'Optional Internet Archive S3 Access Key for Wayback SPN2 (Enter to keep/skip)'
$iaS = Read-PlainFromSecure 'Optional Internet Archive S3 Secret Key for Wayback SPN2 (Enter to keep/skip)'
if ($k) { $existing.keenableApiKey = $k }
if ($t) { $existing.tinyfishApiKey = $t }
if ($iaA) { $existing.iaAccessKey = $iaA }
if ($iaS) { $existing.iaSecretKey = $iaS }

$json = $existing | ConvertTo-Json -Depth 3
[System.IO.File]::WriteAllText($SecretsFile, $json, [System.Text.UTF8Encoding]::new($false))

$user = "$env:USERDOMAIN\$env:USERNAME"
& icacls $SecretsFile /inheritance:r /grant:r "${user}:(R,W)" | Out-Null

Write-Output "Saved $SecretsFile (keenable=$([bool]$existing.keenableApiKey), tinyfish=$([bool]$existing.tinyfishApiKey), iaSpn2=$([bool]($existing.iaAccessKey -and $existing.iaSecretKey))). ACL locked to $user."
