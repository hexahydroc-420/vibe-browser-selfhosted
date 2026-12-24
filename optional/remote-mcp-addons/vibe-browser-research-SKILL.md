---
name: vibe-browser-research
description: Run web research through a self-hosted Vibe Browser MCP server (`http://127.0.0.1:8788/mcp` or an optional Cloudflare MCP Portal) with optional remote search/fetch add-ons (Keenable, TinyFish).
---

# Vibe Browser Web Research (Self-Hosted)

## Tool selection order

1. **Public static URLs & long documents (no tab activation)**
   - `research_efficient_read`: 1–12 explicit public URLs, DNS-pinned anonymous HTTP, HTML/PDF text, YouTube full bundles, lossless long-page reading via `offset` + `matchMode` (`excerpt` | `section` | `slice`).
   - `web_fetch`: single fast public URL (`url`, `extract`), YouTube full bundle in one call, optional image OCR.
   - *(Optional add-on)* `tinyfish_fetch_content`: cloud-rendered Markdown/JSON fetch for JS/SPA pages without opening local browser tabs.
2. **Public web search**
   - *(Self-hosted default)* `research_multi_search`: 1–2 queries across up to 4 public engines (`google`, `bing`, `brave`, `startpage`, `yahoo`) in owned background tabs with FIFO queueing, coalescing, and 60s caching.
   - *(Optional add-on)* `keenable_search_web_pages` (~0.5s, 100k req/mo free tier) and/or `tinyfish_search` (~1.1s, 500 req/hr free tier) for fast initial discovery before falling back to `research_multi_search`.
3. **Interactive, rendered, authenticated, or site-search workflows**
   - Call `list_pages` first without mutating user tabs.
   - Use `new_page(focus: false)` and `close_page` for AI-owned background tabs.
   - For e-commerce / searchable sites, open the top page and use `fill` + `click` on the search UI.
   - Use `research_extract_batch` (`modes[]`) and `frame_*` for structured extraction and OOPIF iframes.
