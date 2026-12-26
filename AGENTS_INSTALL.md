# AI Agent Installation Playbook — Vibe Browser MCP Enhanced

> **Audience**: Autonomous coding / desktop AI agents (Claude Code, Codex, Antigravity, Cursor, Gemini, etc.) asked by a user to install **Vibe Browser MCP Enhanced** on a Windows PC (including a near-fresh Windows 11/10 machine).
> **For human readers**: Use [README.md](./README.md) (English) or [README_ja.md](./README_ja.md) (日本語) instead.

---

## 1. Execution Contract & Hand-Off Boundaries

Follow these operational rules strictly so installation succeeds reliably from a single user prompt:

1. **Automate deterministically**:
   - Probe the host environment first (OS, Node.js, npm, Git, `winget`, Chromium browsers, optional `ffmpeg`/`python`, port availability).
   - Install missing prerequisites (`Node.js 20+`, `Git`, `Microsoft Edge Beta`) via `winget` when available (ask the user only if UAC / elevation or license acceptance blocks non-interactive execution).
   - Install the overlay (`scripts/install-overlay.ps1` or the silent Inno Setup `.exe` from GitHub Releases) into `%LOCALAPPDATA%\vibe-browser-mcp-enhanced` (per-user, no admin required).
   - Verify syntax, relay health, and HTTP MCP readiness before declaring completion.
2. **Always hand off these steps to the human user** (never bypass CAPTCHAs, auth prompts, or browser extension store UI):
   - Installing the official **Vibe Browser** extension from the Chrome Web Store into the target browser (**Microsoft Edge Beta** recommended for isolation).
   - Enabling **"MCP External Control"** inside the Vibe Browser extension settings.
   - Completing any initial site logins the user wants the browser profile to hold.
3. **Adapt cleanly to upstream drift**:
   - If a `winget` package ID, npm package version, or MCP client config path has changed since this document was written, verify live using `winget search`, `npm view @vibebrowser/mcp`, or the **Stable Reference URLs** in Section 6 rather than hardcoding stale assumptions.

---

## 2. Phase 0 — Single-Shot Environment Probe (Windows PowerShell)

Run this read-only diagnostic first to determine which phases are needed:

```powershell
$ErrorActionPreference = 'SilentlyContinue'
$nodeVer = if (Get-Command node) { (node -v) } else { $null }
$npmVer  = if (Get-Command npm)  { (npm -v) }  else { $null }
$gitVer  = if (Get-Command git)  { (git --version) } else { $null }
$winget  = [bool](Get-Command winget)
$browsers = @{
  edge_beta = Test-Path 'C:\Program Files (x86)\Microsoft\Edge Beta\Application\msedge.exe'
  edge      = Test-Path 'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe'
  chrome    = Test-Path 'C:\Program Files\Google\Chrome\Application\chrome.exe'
}
$optional = @{
  ffmpeg  = [bool](Get-Command ffmpeg)
  ffprobe = [bool](Get-Command ffprobe)
  python  = [bool](Get-Command python)
}
$portsBusy = @(8788, 19888, 19889 | Where-Object {
  Get-NetTCPConnection -LocalPort $_ -State Listen -ErrorAction SilentlyContinue
})
[PSCustomObject]@{
  os        = [Environment]::OSVersion.VersionString
  node      = $nodeVer
  npm       = $npmVer
  git       = $gitVer
  winget    = $winget
  browsers  = $browsers
  optional  = $optional
  portsBusy = $portsBusy
  defaultInstallDir = "$env:LOCALAPPDATA\vibe-browser-mcp-enhanced"
} | ConvertTo-Json -Depth 3
```

**Decision criteria**:
- `node`: Must be **v20.0.0 or higher**. If missing or `< 20`, run Phase 1A.
- `git`: Required only for source-clone install (Phase 2B). Not required if using the GitHub Release GUI/silent installer (Phase 2A).
- `browsers.edge_beta`: Recommended dedicated browser to isolate AI automation from the user's daily Chrome/Edge. If absent and user agrees to isolated setup, install via Phase 1B; otherwise any installed Chromium browser works.
- `optional` (`ffmpeg`, `ffprobe`, `python`): Only required for media/PDF/OCR inspection (`research_media_inspect`). Skip unless the user asks for media/OCR tools.

---

## 3. Phase 1 — Bootstrap Prerequisites (Near-Fresh Windows)

### 1A. Install Node.js LTS (and Git if cloning from source)
```powershell
winget install -e --id OpenJS.NodeJS.LTS --accept-package-agreements --accept-source-agreements
# Optional (only needed for git clone):
winget install -e --id Git.Git --accept-package-agreements --accept-source-agreements
```

### 1B. Install Dedicated Browser (Recommended: Microsoft Edge Beta)
```powershell
winget install -e --id Microsoft.Edge.Beta --accept-package-agreements --accept-source-agreements
```

### 1C. Refresh `PATH` in the Current Shell (Critical on Windows)
`winget` updates the registry `PATH`, not the current shell process. Refresh before running `node`/`npm`/`git`:
```powershell
$env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
node -v; npm -v
```

*(Optional for media/OCR tools)*:
```powershell
winget install -e --id Gyan.FFmpeg --accept-package-agreements --accept-source-agreements
winget install -e --id Python.Python.3.12 --accept-package-agreements --accept-source-agreements
```

---

## 4. Phase 2 — Install Vibe Browser MCP Enhanced

Choose **2A** (fastest, no `git` required) or **2B** (from source, ideal if the user wants to modify code or run CI tests).

### Option 2A: Silent Install via Official GitHub Release `.exe` (No Git Required)
1. Fetch the latest release metadata from GitHub API (`https://api.github.com/repos/hexahydroc-420/vibe-browser-mcp-enhanced/releases/latest`) and download `VibeBrowserMcpEnhanced-Setup-*.exe` and `SHA256SUMS.txt`.
2. Verify SHA-256 against `SHA256SUMS.txt`.
3. Run silent per-user install (applies `@vibebrowser/mcp@0.3.6` + enhanced overlay automatically):
```powershell
Start-Process -FilePath ".\VibeBrowserMcpEnhanced-Setup-0.3.6.exe" `
  -ArgumentList "/VERYSILENT","/SUPPRESSMSGBOXES","/NORESTART","/TASKS=applyoverlay" `
  -Wait
```

### Option 2B: Install from Source via CLI
```powershell
$repoDir = "$env:LOCALAPPDATA\vibe-browser-mcp-enhanced-src"
git clone https://github.com/hexahydroc-420/vibe-browser-mcp-enhanced.git $repoDir
powershell -NoProfile -ExecutionPolicy Bypass -File "$repoDir\scripts\install-overlay.ps1" `
  -InstallDir "$env:LOCALAPPDATA\vibe-browser-mcp-enhanced"
```

### Verify Installed Files
```powershell
$inst = "$env:LOCALAPPDATA\vibe-browser-mcp-enhanced"
foreach ($f in @('cli.js','server.js','connection.js','tab-ledger.mjs','local-auth.mjs','web-archive-server.mjs')) {
  $p = Join-Path $inst "dist\$f"
  if (-not (Test-Path $p)) { throw "Missing: $p" }
  node --check $p
}
if (-not (Test-Path (Join-Path $inst "dist\runtime-manifest.json"))) { throw "Missing runtime-manifest.json" }
Write-Output 'STANDALONE_INSTALL_OK'
```

---

## 5. Phase 3 & 4 — Browser Hand-Off, Server Startup & Verification

### 3. User Hand-Off (Browser Extension Setup)
Pause and give the user these concise instructions (open `https://vibebrowser.app` in their chosen browser if appropriate):
1. Open **Microsoft Edge Beta** (or chosen Chromium browser) and install the official **Vibe Browser** extension from `https://vibebrowser.app` (Chrome Web Store).
2. Click the Vibe extension icon → **Settings** → enable **"MCP External Control"** (Local mode).
3. Reply once enabled so the agent can verify connectivity.

### 4. Start Local Streamable HTTP MCP Server (Detached)
> **Windows Warning**: Do **not** run `Start-LocalHttpMcp.ps1` synchronously inside a short-lived shell turn that terminates child processes on exit. Launch it detached or in a persistent terminal:

```powershell
$inst = "$env:LOCALAPPDATA\vibe-browser-mcp-enhanced"
$script = Join-Path $inst "scripts\Start-LocalHttpMcp.ps1"
# If installed from source (Option 2B), point $script to "$repoDir\scripts\Start-LocalHttpMcp.ps1".
Start-Process -FilePath "powershell.exe" `
  -ArgumentList "-NoProfile","-ExecutionPolicy","Bypass","-File","`"$script`"","-InstallDir","`"$inst`"" `
  -WindowStyle Minimized
Start-Sleep -Seconds 3
```

### 5. Run Verification Checks
```powershell
$scriptsDir = "$env:LOCALAPPDATA\vibe-browser-mcp-enhanced\scripts" # or "$repoDir\scripts"
node "$scriptsDir\Test-VibeRelayHealth.mjs"
node "$scriptsDir\Test-VibeHttpHealth.mjs"
node "$scriptsDir\Check-VibeLocalHealth.mjs"
```

**Pass criteria**:
- `Test-VibeRelayHealth.mjs`: `{"ok":true,"sessions":["session_..."]}`
- `Test-VibeHttpHealth.mjs`: `ready`
- `Check-VibeLocalHealth.mjs`: HTTP MCP reachable on `127.0.0.1:8788/mcp`, `ext=true`, tools catalog populated.

### 6. Register MCP Client Config
Add to the user's MCP client configuration (exact config file location depends on the client — check client docs if unsure):
```json
{
  "mcpServers": {
    "vibe-browser": {
      "url": "http://127.0.0.1:8788/mcp"
    }
  }
}
```

### 7. Optional Post-Install Hardening (Windows)
- **Audio protection for primary browser**: Run `scripts\Set-VibeBackgroundPriority.ps1` to lower dedicated AI browser processes (`Edge Beta`) to `BelowNormal` (Priority 6).
- **Opt-in loopback Bearer auth**: Set `VIBE_LOCAL_AUTH_TOKEN` (or pass `-AuthToken <secret>` to `scripts\Start-LocalHttpMcp.ps1`) to require `Authorization: Bearer <secret>` on `http://127.0.0.1:8788/mcp`.
- **External search MCP hybrid mode**: If the user also uses Keenable or TinyFish, start with `-LocalSearchMode fallback` (`VIBE_LOCAL_SEARCH_MODE=fallback`).

---

## 6. Failure Recovery Matrix

| Symptom | Likely Cause | Deterministic Recovery |
| :--- | :--- | :--- |
| `node` / `git` not recognized after `winget` | Shell `PATH` not refreshed | Run Phase 1C `PATH` refresh command |
| `sessions: []` or `ext=false` | Browser extension not installed or `MCP External Control` disabled | Prompt user to complete Phase 3 hand-off; confirm local relay is listening on `19888`/`19889` |
| `EADDRINUSE` on port `8788` | Another process or existing instance owns `8788` | Check `Get-NetTCPConnection -LocalPort 8788`; reuse existing healthy instance or pass `-Port 8789` |
| `403` / `Invalid Host` when probing `127.0.0.1:8788` | DNS-rebinding `Host` header check | Pass `Host: 127.0.0.1:8788` (or match `--allow-host`) |
| `npm install` fails with peer/version mismatch | Upstream `@vibebrowser/mcp` registry update | Check `npm view @vibebrowser/mcp versions`; pin `-BaseVersion 0.3.6` (matching `overlay/dist`) |
| SmartScreen blocks `.exe` in interactive mode | Unsigned OSS binary | Use silent CLI install (Option 2B) or compile locally via `installer\Build-Installer.ps1` |

---

## 7. Stable Canonical Reference URLs (For Web Research / Drift Recovery)

If any tool flag, package ID, protocol detail, or platform behavior changes over time, agents should consult these primary sources first:

- **This Project (Vibe Browser MCP Enhanced)**:
  - Repository: `https://github.com/hexahydroc-420/vibe-browser-mcp-enhanced`
  - Releases & Checksums: `https://github.com/hexahydroc-420/vibe-browser-mcp-enhanced/releases`
  - Latest Release JSON API: `https://api.github.com/repos/hexahydroc-420/vibe-browser-mcp-enhanced/releases/latest`
  - CI Workflow (authoritative test commands): `https://github.com/hexahydroc-420/vibe-browser-mcp-enhanced/blob/main/.github/workflows/ci.yml`
- **Upstream Vibe Browser & MCP**:
  - Upstream MCP Server Repo: `https://github.com/VibeTechnologies/vibe-mcp`
  - npm Package Metadata: `https://www.npmjs.com/package/@vibebrowser/mcp`
  - Official Vibe Browser / Extension Portal: `https://vibebrowser.app`
- **Model Context Protocol (MCP)**:
  - Official Specification & Transports (Streamable HTTP): `https://modelcontextprotocol.io/specification`
  - MCP Documentation Hub: `https://modelcontextprotocol.io/docs`
- **Windows Runtime & Packaging**:
  - Node.js Downloads & LTS Schedule: `https://nodejs.org/`
  - Microsoft `winget` CLI Reference: `https://learn.microsoft.com/windows/package-manager/winget/`
  - Microsoft Edge Insider (Edge Beta): `https://www.microsoft.com/edge/download/insider`
  - Inno Setup Official Info: `https://jrsoftware.org/isinfo.php`
- **Optional Add-Ons (Only if Requested by User)**:
  - Cloudflare Tunnel / Access / Workers Docs: `https://developers.cloudflare.com/`
  - Keenable MCP: `https://keenable.ai/`
  - TinyFish MCP: `https://www.tinyfish.ai/`
