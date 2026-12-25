---
name: vibe-browser-research
description: Run web research through a self-hosted Vibe Browser MCP server (`http://127.0.0.1:8788/mcp` or an optional Cloudflare MCP Portal) with optional 4-layer remote search/fetch/backup add-ons (Keenable, TinyFish).
---

# Vibe Browser Web Research (Self-Hosted + Optional 4-Layer Add-Ons)

## Tool selection order

1. **Initial search**
   - *(Self-hosted default)* `research_multi_search`: 1–2 queries across up to 4 public engines (`google`, `bing`, `brave`, `startpage`, `yahoo`) in owned background tabs with FIFO queueing, coalescing, and 60s caching.
   - *(Optional add-on — set `VIBE_LOCAL_SEARCH_MODE=fallback`)* Run `keenable_search_web_pages` (~0.5s, 100k/mo free tier; `max_results: 10–20` costs $0 extra) and `tinyfish_search` (~1.1s, 500/hr & 12k/day free; supports `location`, `language`, `recency_minutes`) in parallel, reserving `research_multi_search(fallbackReason=...)` for fallback only.
2. **Tabless URL reading, Web Archives & JS offload**
   - `research_efficient_read`: 1–12 explicit public URLs, DNS-pinned anonymous HTTP, HTML/PDF text, YouTube full bundles, lossless long-page reading via `offset` + `matchMode` (`excerpt` | `section` | `slice`), and `archiveFallback: true` automatic dead-link recovery.
   - `web_fetch` / `get_yt_captions` / `research_media_inspect`: fast single-URL read (with optional `archiveFallback: true` and BM25 multi-word `extract`), 1-call YouTube bundle/captions, public image/PDF/media inspection.
   - **Web Archives (`research_archive_lookup`, `research_archive_read`, `research_archive_diff`, `research_archive_local`)**: parallel lookup across Arquivo.pt (`textsearch` + CDX `status:200` dead-link rescue), Wayback CDX, Common Crawl Index (with circuit-breaker cooldown), Megalodon, and Ghostarchive; multi-provider failover replay with per-hop DNS SSRF guards, BM25/`offset` pagination, optional Level 2 real-browser escalation (strict CAPTCHA clean-stop), O(n log n) Patience diff (including `after: "live"`), and local MHTML indexing/search/save (`VIBE_ARCHIVE_DIR`, optional Wayback SPN2 via `IA_ACCESS_KEY`/`IA_SECRET_KEY`).
   - *(Optional add-on)* `keenable_fetch_page_content`: batch up to 20 URLs/call with server-side `prompt` extraction (included in Keenable's 100k pages/mo free tier).
   - *(Optional add-on)* `tinyfish_fetch_content`: batch up to 10 URLs/call (1,000 URLs/day free, residential IP + anti-bot, `include_selectors`/`ttl`) to offload JS/SPA or 403 public pages without local tabs.
   - *(Optional add-on)* `research_budget_status`: read-only (`$0`, 60s cache) free-tier quota lookup for optional Keenable/TinyFish keys stored via `scripts/Set-ResearchProviderKeys.ps1` or env vars.
3. **Interactive, rendered, authenticated, or site-search workflows (Local Real Browser)**
   - Call `list_pages` first; open AI-owned background tabs via `new_page(focus: false, waitForReady: true)`.
   - For e-commerce / searchable sites, open the top page and use `fill` + `click` on the search UI.
   - Use `frame_snapshot` → `frame_fill` / `frame_click` / `frame_wait` / `frame_search` (cross-session hardened, SPA query/hash safe) and `research_action_sequence` (`placeholder` matching, SPA `history.replaceState` safe).
   - Use `research_extract_batch(tabIds, mode, modes[])` for multi-mode extraction, and always `close_page` when done.
4. **Optional Emergency Cloud Browser Backup**
   - *(Optional add-on)* `tinyfish_run_web_automation` (metered ~$0.016/step from prepaid Wallet; auto-closes): reserve strictly for when the local self-hosted PC / browser is offline, unreachable, or locally IP-blocked.
