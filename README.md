# Vibe Browser MCP Enhanced (Extended Self-Hosted Overlay)

[日本語版 README はこちら (README_ja.md)](./README_ja.md) | **For AI Agents**: See [AGENTS_INSTALL.md](./AGENTS_INSTALL.md) (dedicated agent setup playbook & canonical references; also indexed in [llms.txt](./llms.txt))

An unofficial **self-hosted PC-first standalone MCP server** derived from [`@vibebrowser/mcp`](https://www.npmjs.com/package/@vibebrowser/mcp) (`0.3.6`, Apache-2.0). Runs independently without overwriting `node_modules/@vibebrowser/mcp`.

All core capabilities—multi-engine background search, lossless long-document HTTP reading, YouTube full-bundle extraction, OOPIF iframe inspection, batch tab extraction, media inspection, and resilient relay handling—run **directly on your own PC** without requiring any third-party cloud service. External remote MCP services (such as **Keenable**, **TinyFish**, or a **Cloudflare Zero Trust MCP Portal / OAuth Gateway**) are strictly **optional plug-in add-ons**.

---

## Key Enhancements Over Upstream `@vibebrowser/mcp`

- **Self-Hosted PC Core (Zero Cloud Dependencies)**:
  - **Web Archive Suite (`research_archive_lookup`, `research_archive_read`, `research_archive_diff`, `research_archive_local`)**: Parallel cached discovery across Arquivo.pt (`textsearch` + CDX `status:200` dead-link rescue), Wayback Machine CDX, Common Crawl Index (circuit-breaker cooldown), Megalodon, and Ghostarchive; multi-provider failover replay with per-hop DNS SSRF validation (`redirect: 'manual'`), Common Crawl WARC byte-range extraction, BM25/`offset` pagination, Level 2 real-browser rendering escalation (with strict CAPTCHA clean-stop), O(n log n) Patience diff (`before` vs `after` or `"live"`), and buffer-level local MHTML indexing/search/diff (`VIBE_ARCHIVE_DIR`, optional Wayback SPN2 via `IA_ACCESS_KEY`/`IA_SECRET_KEY`).
  - `research_efficient_read`: DNS-pinned anonymous HTTP reader for 1–12 URLs with BM25 excerpts, `offset` + `matchMode` (`excerpt` | `section` | `slice`) lossless long-document reading, `archiveFallback: true` automatic dead-link recovery, and YouTube bundles.
  - `research_multi_search`: Owned background-tab search across up to 4 engines (`google`, `bing`, `brave`, `startpage`, `yahoo`) with FIFO queueing, identical-query coalescing, and 60s clean-result caching.
  - `web_fetch` & YouTube InnerTube bundle: Article-first plain-text extraction with BM25 multi-word `extract` fallback, `archiveFallback: true` dead-link recovery, binary payload guards, RFC 9111 `304 Not Modified` CDN image revalidation, plus single-call YouTube metadata, chapters, timestamped captions, and top comments (no browser tab required).
  - `research_budget_status`: Optional read-only (`$0`, 60s cache) free-tier quota lookup for Keenable/TinyFish API keys stored locally via `scripts/Set-ResearchProviderKeys.ps1` or environment variables (never exposes keys or PII).
  - `research_extract_batch`: Multi-mode extraction (`modes[]`: `article`, `links`, `images`, `tables`, `headings`, `search`, `metadata`, `media`, `frames`, `text`) across up to 6 tabs in one call.
  - `frame_*` & `frame_json_capture`: OOPIF iframe inspection and bounded read-only JSON capture.
  - `research_media_inspect`: Public image/PDF/audio/video metadata, interval seeking, and optional OCR (configure `VIBE_FFMPEG_PATH`, `VIBE_FFPROBE_PATH`, `VIBE_PYTHON_PATH` via environment variables).
  - `auth_status` & `auth_ensure`: Detects expired sessions and brings the login screen forward for manual user login without ever reading passwords (configure optional target services in `overlay/dist/auth-recovery-policy.json`; defaults to empty `services: []`).
  - **Local Hardware & Browser Telemetry**: Optional read-only metrics tools (`get_hardware_metrics`, `get_gpu_status`, `get_browser_metrics`, etc.) used by `adaptive-concurrency.mjs` when a local monitor is present.
  - **Tool Profiles (`full` / `core` / `research`)**: Filter exposed tools via `x-vibe-profile` header or `?profile=` query parameter.
  - **Automated MCP Tab Lifecycle & Audio-Safe Resource Throttling**:
    - `tab-ledger.mjs` (`McpTabLedger`): Fail-closed ownership tracking for `new_page` background tabs with automatic TTL (20m) and LRU (max 6 open) cleanup, permanent hand-off protection when a tab becomes `[ACTIVE]` or receives `switch_to_page`, and crash/restart persistence (`VIBE_TAB_LEDGER_*`).
    - `multi-search-server.mjs`: Automatically closes hidden AI-owned search tabs redirected to known challenge pages (e.g. Google `/sorry/index`) so zombie tabs do not accumulate.
    - `adaptive-concurrency.mjs` & `scripts/Set-VibeBackgroundPriority.ps1`: Monitors integrated GPU (iGPU) 3D engine & VRAM pressure alongside dGPU (`igpu_pressure` -> `browser: 1`) and lowers background AI browser processes to `BelowNormal` (Priority 6) so primary browser audio (`audiodg.exe` / Chrome `AudioService`) is never preempted.
  - **Resilient Relay & Session Management**: Conservative reconnect/recovery, deterministic `tools/list` sorting, tab scheduler lanes, and upstream PR #162 remote relay liveness contracts (`extension_reconnecting` 10s grace window, `unknown_session`/close `4004` decoding, structured `RelayRequestError.errorCode`, and 3s dispatcher-path `probeExtensionResponsive()` / `measureExtensionState()`).

---

## Repository Layout

```text
vibe-browser-mcp-enhanced/
├── overlay/dist/                          # Enhanced/patched modules applied on top of @vibebrowser/mcp@0.3.6
├── installer/
│   ├── VibeBrowserMcpEnhanced.iss         # Inno Setup 7 bilingual (EN/JA) per-user Windows GUI installer script
│   └── Build-Installer.ps1                # Compiles VibeBrowserMcpEnhanced-Setup-0.3.6.exe + SHA256SUMS.txt
├── scripts/
│   ├── install-overlay.ps1                # One-command Windows CLI installer (installs upstream + applies overlay)
│   ├── Start-LocalHttpMcp.ps1             # Local self-hosted Streamable HTTP MCP launcher (127.0.0.1:8788/mcp)
│   ├── Set-VibeBackgroundPriority.ps1     # Lowers dedicated AI browser priority to BelowNormal (audio protection)
│   ├── Check-VibeLocalHealth.mjs          # Portable local HTTP MCP & archive/budget capability probe
│   ├── Set-ResearchProviderKeys.ps1       # Optional local NTFS-ACL-locked key setup (Keenable / TinyFish / IA SPN2)
│   ├── Select-VibeLocalSession.mjs        # Active browser relay session selector
│   ├── Test-VibeRelayHealth.mjs           # Relay health check
│   └── Test-VibeHttpHealth.mjs            # HTTP MCP health check
├── optional/
│   ├── remote-mcp-addons/
│   │   ├── mcp_config.selfhosted.example.json    # Pure local PC MCP config
│   │   ├── mcp_config.with-addons.example.json   # Optional Keenable + TinyFish add-on config
│   │   └── vibe-browser-research-SKILL.md        # Agent routing skill template
│   ├── cloudflare-oauth-gateway/                 # Optional Cloudflare Workers OAuth 2.1 gateway template (23 unit tests)
│   └── quality-audit/                            # Portable syntax, invariant, tab-ledger, and Opengrep checks
├── .github/workflows/ci.yml                      # Automated CI test and validation workflow
├── AGENTS_INSTALL.md                             # Dedicated AI-agent installation playbook & reference index
├── llms.txt                                      # Machine-readable project index for AI agents
├── README.md
├── README_ja.md
└── LICENSE
```

---

## Quickstart (Self-Hosted on Windows PC)

### Prerequisites
- **Node.js 20+**
- **Chromium-based browser** (Microsoft Edge / Edge Beta / Chrome) with the Vibe Browser extension installed and connected to the local relay.
- *(Optional for media/PDF/OCR tools)* `ffmpeg`, `ffprobe`, and `python` on `PATH` (or set `VIBE_FFMPEG_PATH`, `VIBE_FFPROBE_PATH`, `VIBE_PYTHON_PATH`).

### 1. Install

#### Option A: Windows GUI Installer (Recommended for New Users)
1. Download `VibeBrowserMcpEnhanced-Setup-0.3.6.exe` (and verify `SHA256SUMS.txt`) from the [GitHub Releases](https://github.com/hexahydroc-420/vibe-browser-mcp-enhanced/releases) page.
2. Run the installer (no administrator privileges required; installs into `%LOCALAPPDATA%\vibe-browser-mcp-enhanced`, automatically installs upstream `@vibebrowser/mcp@0.3.6` + applies the overlay, creates Start Menu shortcuts, and offers a 1-click link to install the official Vibe Browser extension).
   - *Note*: Because this is an unsigned community OSS build, Windows SmartScreen may show a warning on first launch (`More info` -> `Run anyway`), or you can inspect and compile the installer yourself with Inno Setup 6/7 via `.\installer\Build-Installer.ps1`.

#### Option B: CLI Install from Source
```powershell
git clone https://github.com/hexahydroc-420/vibe-browser-mcp-enhanced.git
cd vibe-browser-mcp-enhanced
powershell -ExecutionPolicy Bypass -File .\scripts\install-overlay.ps1
```
By default this installs into `%LOCALAPPDATA%\vibe-browser-mcp-enhanced`. Pass `-InstallDir "C:\Apps\vibebrowser-mcp"` to choose another folder.

### 2. Start the Local Streamable HTTP MCP Server
```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\Start-LocalHttpMcp.ps1
```
The MCP endpoint is now available locally at:
```text
http://127.0.0.1:8788/mcp
```

### 3. Connect Your MCP Client
Copy `optional/remote-mcp-addons/mcp_config.selfhosted.example.json` into your MCP client configuration:
```json
{
  "mcpServers": {
    "vibe-browser": {
      "url": "http://127.0.0.1:8788/mcp"
    }
  }
}
```

### Environment Variables (Optional)
All environment variables are optional and fall back to safe defaults (`PATH` or the OS temp directory) when unset:

| Variable | Default | Purpose |
| --- | --- | --- |
| `VIBE_FFMPEG_PATH` | `ffmpeg` | Path to `ffmpeg` binary for audio/video inspection |
| `VIBE_FFPROBE_PATH` | `ffprobe` | Path to `ffprobe` binary for media metadata |
| `VIBE_PYTHON_PATH` | `python` | Path to Python binary for optional PDF/image codecs |
| `VIBE_TRANSIENT_DIR` | `<os.tmpdir>/vibe-mcp-transient` | Transient workspace for media range/interval ops |
| `VIBE_ARCHIVE_DIR` | `<os.tmpdir>/vibe-mhtml-archives` | Directory for local MHTML archive storage |
| `VIBE_EVIDENCE_DIR` | `<os.tmpdir>/vibe-research-evidence` | Directory for public news evidence cache |
| `VIBE_LOCAL_SEARCH_MODE` | `enabled` | Local browser search policy: `enabled` (default for standalone PC), `fallback` (require `fallbackReason` when external search MCPs like Keenable/TinyFish are configured), or `disabled` |
| `VIBE_RESEARCH_SECRETS_FILE` | `~/.config/vibe-browser/research-providers.json` | Optional local JSON file for Keenable/TinyFish/IA SPN2 API keys (or use `KEENABLE_API_KEY`, `TINYFISH_API_KEY`, `IA_ACCESS_KEY`, `IA_SECRET_KEY`) |
| `VIBE_TAB_LEDGER_TTL_MS` | `1200000` (20m) | Idle TTL before auto-closing non-active MCP-owned background research tabs |
| `VIBE_TAB_LEDGER_MAX_OPEN` | `6` | Maximum concurrent MCP-owned background research tabs before LRU eviction |
| `VIBE_LOCAL_AUTH_TOKEN` | *(unset)* | Optional opt-in Bearer token required on `http://127.0.0.1:8788/mcp` (`Authorization: Bearer <token>`), or pass `-AuthToken` to `Start-LocalHttpMcp.ps1` |
| `VIBE_CLOUD_SSH_HOST` | *(disabled)* | Optional SSH host alias for remote HTTP offload |

### Verification & Automated Quality Checks
Run the bundled unit tests and health checks locally (also enforced by GitHub Actions CI on both **Ubuntu** and **Windows**):
```powershell
node --test .\optional\quality-audit\test-overlay-invariants.mjs
node --test .\optional\quality-audit\test-tab-ledger-and-igpu.mjs
node --test .\optional\quality-audit\test-core-research-and-security.mjs
node --test .\optional\cloudflare-oauth-gateway\tests\*.test.mjs
node .\scripts\Check-VibeLocalHealth.mjs
```

---

## Optional Add-Ons (Not Required for Core Usage)

### A. Faster Initial Search & JS-Fetch Offload (Keenable / TinyFish)
If you want to accelerate initial public web search and avoid opening local browser tabs (or hitting search-engine CAPTCHAs), you can optionally add hosted remote MCP servers alongside your local Vibe Browser:

- **Keenable (`https://api.keenable.ai/mcp`)**: ~0.5s/query, generous free tier ($400/mo = 100,000 searches or page fetches/month, `search.extra_result` is $0 so `max_results: 10–20` is free). Pair `search_web_pages` with `fetch_page_content` (up to 20 URLs/call + server-side `prompt` extraction at no extra cost).
- **TinyFish (`https://agent.tinyfish.ai/mcp`)**: Free Hobby tier includes `search` (500 req/hr & 12,000/day, with `location`/`language`/`recency_minutes`) and `fetch_content` (1,000 URLs/day, up to 10 URLs/call, residential IP + anti-bot + `include_selectors`/`ttl`). Optionally expose `run_web_automation` (~$0.016/step from prepaid Wallet, auto-closes) strictly as an emergency cloud backup when your self-hosted PC is offline, while keeping all other metered tools disabled.
- When using external search MCPs, start your local server with `-LocalSearchMode fallback` (`VIBE_LOCAL_SEARCH_MODE=fallback`) so `research_multi_search` requires an explicit `fallbackReason`.

See [`optional/remote-mcp-addons/mcp_config.with-addons.example.json`](./optional/remote-mcp-addons/mcp_config.with-addons.example.json) and [`optional/remote-mcp-addons/vibe-browser-research-SKILL.md`](./optional/remote-mcp-addons/vibe-browser-research-SKILL.md).

### B. Remote Access via Cloudflare Tunnel & OAuth Gateway
To access your self-hosted PC from remote/mobile clients:
1. Expose `http://127.0.0.1:8788` through a private **Cloudflare Tunnel** protected by **Cloudflare Access**.
2. Optionally deploy [`optional/cloudflare-oauth-gateway/`](./optional/cloudflare-oauth-gateway/) (copy `wrangler.jsonc.example` to `wrangler.jsonc`, replace placeholder domains/KV ID, and set `UPSTREAM_CLIENT_ID`, `UPSTREAM_CLIENT_SECRET`, `AUTH_APP_AUD` via `wrangler secret put`).
3. If using a Cloudflare Zero Trust MCP Portal, consider setting `access_token_lifetime` to `24h` and `session_duration` to `730h` to avoid frequent OAuth re-authentication prompts.

---

## Browser Isolation & Maintenance Target
To keep AI browser automation cleanly separated from daily browsing (standard Chrome / Edge), the author assigns **Microsoft Edge Beta** exclusively to Vibe Browser (with occasional manual interaction only for tasks like initial site login).

- **Compatibility**: The Vibe extension and this MCP overlay are expected to work broadly across Chromium-based browsers (Chrome, Edge, Brave, etc.).
- **Primary maintenance target**: Long-term operation, testing, and maintenance by the author are performed on **Microsoft Edge Beta**.
- **Unobtrusive background workflow (4t Tray Minimizer)**: In daily use, the author keeps Edge Beta minimized to the Windows system tray via **4t Tray Minimizer**. This allows smooth one-click/hotkey switching between fully hidden background operation and manual intervention (such as logins) while avoiding disruption to regular PC work.
- **Benefits of a dedicated browser**: Isolating AI traffic in a separate browser binary makes it easy to protect personal profiles/cookies, apply Windows background priority lowering (`scripts/Set-VibeBackgroundPriority.ps1`) to avoid audio dropouts in your primary browser, and offload the AI browser to an integrated GPU (iGPU).

## Security & Operational Considerations
- **Standalone package architecture & startup integrity check**: Ships all Apache-2.0 runtime entrypoints (`package.json`, `NOTICE`, `overlay/dist/*`) so `npm update @vibebrowser/mcp` can never overwrite or break enhanced features. `Start-LocalHttpMcp.ps1` verifies core file SHA-256 hashes against `runtime-manifest.json` on startup (optional `-LegacyOverlay` mode retained for backward compatibility).
- **Pinned upstream base (`@vibebrowser/mcp@0.3.6`)**: Upstream improvements are merged intentionally into this standalone package rather than silently overwritten.
- **Local HTTP endpoint boundary (`127.0.0.1:8788`)**: By default the local launcher binds to loopback without an auth token for single-user desktop convenience. Any process on the same PC can reach `127.0.0.1:8788`; set `VIBE_LOCAL_AUTH_TOKEN` (or pass `-AuthToken` to `scripts/Start-LocalHttpMcp.ps1`) to require `Authorization: Bearer <token>` even on loopback. Never expose it directly to a network without an authenticating reverse proxy (such as Cloudflare Tunnel + Cloudflare Access).
- **Prompt injection defense**: Driving a logged-in browser carries inherent prompt-injection risk from untrusted web content. Use an isolated browser profile, avoid signing into high-risk financial/admin accounts, and keep human confirmation for state-changing actions.
- **Official extension permissions & privacy**: The official Vibe Browser Chrome Web Store extension is maintained by Vibe Technologies and requires broad browser permissions (`debugger`, tabs, host access). Review the upstream privacy policy at `https://vibebrowser.app/privacy` before use.

## License & Free Reuse / Redistribution
Licensed under **Apache-2.0** (matching upstream `@vibebrowser/mcp`; see [`LICENSE`](./LICENSE)).

- **No prior permission or contact with the author is required**: You are free to fork, modify, re-customize, redistribute, publish your own builds, and use this overlay commercially or non-commercially, subject only to standard Apache-2.0 terms (retaining copyright/license notices and noting modifications).
- **Upstream browser extension note**: The official Vibe Browser extension distributed via the Chrome Web Store is governed by its own upstream terms/license and is not redistributed inside this repository.
