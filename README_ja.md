# Vibe Browser Self-Hosted（改造版 MCP オーバーレイ）

[English README is here (README.md)](./README.md)

[`@vibebrowser/mcp`](https://www.npmjs.com/package/@vibebrowser/mcp) (`0.3.6`) をベースに、**自宅 PC のセルフホストだけで主機能を完結できる**よう再構成・個人情報除去を行った非公式オーバーレイです。

複数エンジン並列検索、長文ページのロスレス HTTP 読込、YouTube フルバンドル取得、OOPIF iframe 検査、複数タブ一括抽出、メディア解析、リレー接続の安定化など、主要機能はすべて **ローカル PC 単体** で動作します。**Keenable** や **TinyFish** などの外部リモート MCP、および **Cloudflare Zero Trust MCP Portal / OAuth Gateway** は、必要な人だけが任意で追加できるオプション構成としています。

---

## 上流 `@vibebrowser/mcp` からの主な拡張点

- **PC セルフホスト完結（外部クラウド不要）**:
  - `research_efficient_read`: 1〜12 URL をタブ起動なしで匿名 HTTP 読込（DNS 固定・BM25 抜粋・`offset` + `matchMode` (`excerpt` | `section` | `slice`) による長文ロスレス読込・YouTube バンドル対応）。
  - `research_multi_search`: 最大4検索エンジン（`google`, `bing`, `brave`, `startpage`, `yahoo`）を専用バックグラウンドタブで検索。FIFO キュー・同一クエリ統合・60 秒キャッシュ付き。
  - `web_fetch` / YouTube InnerTube 統合: 本文優先の高速抽出に加え、YouTube のメタ情報・チャプター・タイムスタンプ付き字幕・上位コメントをタブなしで 1 コール取得。
  - `research_extract_batch`: 最大6タブに対し `modes[]`（`article`, `links`, `images`, `tables`, `headings`, `search`, `metadata`, `media`, `frames`, `text`）を 1 コールで一括抽出。
  - `frame_*` / `frame_json_capture`: OOPIF クロスオリジン iframe 検査および読み取り専用 JSON キャプチャ。
  - `research_media_inspect`: 公開画像・PDF・音声・動画のメタ情報・区間シーク・OCR（`ffmpeg` / `ffprobe` / `python` を環境変数または `PATH` で指定可能）。
  - **ツールプロファイル（`full` / `core` / `research`）**: `x-vibe-profile` ヘッダーまたは `?profile=` クエリで公開ツール数を切替。
  - **接続安定化**: リレー再接続耐性、決定的な `tools/list` ソート、タブスケジューラのレーン分離。

---

## ディレクトリ構成

```text
vibe-browser-selfhosted/
├── overlay/dist/                          # @vibebrowser/mcp@0.3.6 に上書きするサニタイズ済み拡張モジュール群
├── scripts/
│   ├── install-overlay.ps1                # Windows 向けワンコマンド導入スクリプト（上流導入＋オーバーレイ適用）
│   ├── Start-LocalHttpMcp.ps1             # ローカル Streamable HTTP MCP 起動スクリプト（127.0.0.1:8788/mcp）
│   ├── Select-VibeLocalSession.mjs        # アクティブなリレーセッション選択ヘルパー
│   ├── Test-VibeRelayHealth.mjs           # リレー疎通確認スクリプト
│   └── Test-VibeHttpHealth.mjs            # HTTP MCP 疎通確認スクリプト
├── optional/
│   ├── remote-mcp-addons/
│   │   ├── mcp_config.selfhosted.example.json    # PC ローカル完結の MCP 設定例
│   │   ├── mcp_config.with-addons.example.json   # Keenable / TinyFish を任意追加する設定例
│   │   └── vibe-browser-research-SKILL.md        # エージェント向けルーティングスキル雛形
│   └── cloudflare-oauth-gateway/                 # 任意：Cloudflare Workers OAuth 2.1 ゲートウェイ雛形
├── README.md
├── README_ja.md
└── LICENSE
```

---

## クイックスタート（Windows PC セルフホスト）

### 前提環境
- **Node.js 20 以上**
- **Chromium 系ブラウザ**（Microsoft Edge / Edge Beta / Chrome）に Vibe Browser 拡張機能を導入し、ローカルリレーへ接続済みであること
- *（任意・メディア/PDF/OCR 利用時）* `ffmpeg` / `ffprobe` / `python` が `PATH` にあること（または環境変数で指定）

### 1. 上流パッケージ導入＆オーバーレイ適用
```powershell
git clone https://github.com/hexahydroc-420/vibe-browser-selfhosted.git
cd vibe-browser-selfhosted
powershell -ExecutionPolicy Bypass -File .\scripts\install-overlay.ps1
```
既定では `%LOCALAPPDATA%\vibe-browser-selfhosted` に導入されます。別フォルダへ入れる場合は `-InstallDir "C:\Apps\vibebrowser-mcp"` を指定してください。

### 2. ローカル Streamable HTTP MCP サーバーを起動
```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\Start-LocalHttpMcp.ps1
```
起動後、以下のローカルエンドポイントで待ち受けます。
```text
http://127.0.0.1:8788/mcp
```

### 3. MCP クライアントから接続
`optional/remote-mcp-addons/mcp_config.selfhosted.example.json` を参考に、MCP クライアント設定へ追加します。
```json
{
  "mcpServers": {
    "vibe-browser": {
      "url": "http://127.0.0.1:8788/mcp"
    }
  }
}
```

### 環境変数（任意設定）
ハードコードされた個人パスはすべて排除しており、未指定時は `PATH` または OS 一時ディレクトリへフォールバックします。

| 環境変数 | 既定値 | 用途 |
| --- | --- | --- |
| `VIBE_FFMPEG_PATH` | `ffmpeg` | 音声・動画解析用 `ffmpeg` パス |
| `VIBE_FFPROBE_PATH` | `ffprobe` | メディアメタ情報取得用 `ffprobe` パス |
| `VIBE_PYTHON_PATH` | `python` | PDF / 画像処理用 Python パス |
| `VIBE_TRANSIENT_DIR` | `<os.tmpdir>/vibe-mcp-transient` | メディア解析用の一時作業ディレクトリ |
| `VIBE_ARCHIVE_DIR` | `<os.tmpdir>/vibe-mhtml-archives` | ローカル MHTML アーカイブ保存先 |
| `VIBE_EVIDENCE_DIR` | `<os.tmpdir>/vibe-research-evidence` | 公開ニュース取得キャッシュ保存先 |
| `VIBE_LOCAL_SEARCH_MODE` | `enabled` | ローカル検索（`research_multi_search`）の制御モード：`enabled`（セルフホスト単体既定）、`fallback`（外部検索 MCP 併用時に `fallbackReason` 指定を要求）、`disabled`（無効化）。`Start-LocalHttpMcp.ps1 -LocalSearchMode fallback` でも指定可 |
| `VIBE_CLOUD_SSH_HOST` | *（無効）* | 任意の外部 SSH オフロード先ホスト名 |

---

## 任意アドオン（主機能には不要）

### A. 初動検索の高速化・JS 取得分散（Keenable / TinyFish）
ローカルブラウザのタブ負荷や検索エンジンの CAPTCHA を減らし、初動検索を高速化したい場合は、無料枠の大きい外部リモート MCP を任意で併用できます。

- **Keenable (`https://api.keenable.ai/mcp`)**: 約 0.5 秒/クエリ。月 \$400（100,000 検索またはページ取得/月）の無料枠があり、`search.extra_result` は \$0 のため `max_results: 10〜20` でも消費は1回分。`search_web_pages` に加え、`fetch_page_content`（最大20 URL一括＋追加課金なしのサーバー側 `prompt` 要点抽出）も同一無料枠で活用可能。
- **TinyFish (`https://agent.tinyfish.ai/mcp`)**: 無料 Hobby 枠で `search`（500回/時・日12,000回、`location`/`language`/`recency_minutes` 対応）と `fetch_content`（日1,000 URL・最大10 URL一括・レジデンシャル IP＋アンチボット＋`include_selectors`/`ttl`）を利用可能。自宅 PC 不在時の非常用クラウド予備経路としてのみ `run_web_automation`（約\$0.016/ステップ・完了時自動終了）を残し、他の有料ツールは無効化しておく運用が安全。
- 外部検索 MCP 併用時は `Start-LocalHttpMcp.ps1 -LocalSearchMode fallback`（`VIBE_LOCAL_SEARCH_MODE=fallback`）で起動すると、`research_multi_search` に `fallbackReason` 指定を要求するフォールバック専用モードへ切り替えられます。

設定例は [`optional/remote-mcp-addons/mcp_config.with-addons.example.json`](./optional/remote-mcp-addons/mcp_config.with-addons.example.json) および [`optional/remote-mcp-addons/vibe-browser-research-SKILL.md`](./optional/remote-mcp-addons/vibe-browser-research-SKILL.md) を参照してください。

### B. Cloudflare Tunnel / OAuth Gateway によるリモート接続
外出先やモバイル等から自宅 PC の Vibe Browser を利用したい場合：
1. `http://127.0.0.1:8788` をプライベートな **Cloudflare Tunnel**＋**Cloudflare Access** で保護して公開します。
2. 必要に応じて [`optional/cloudflare-oauth-gateway/`](./optional/cloudflare-oauth-gateway/) をデプロイします（`wrangler.jsonc.example` を `wrangler.jsonc` にコピーし、ドメイン・KV ID を自身の値へ置換、`UPSTREAM_CLIENT_ID` / `UPSTREAM_CLIENT_SECRET` / `AUTH_APP_AUD` を `wrangler secret put` で設定）。
3. Cloudflare Zero Trust MCP Portal を使う場合、Access アプリの `access_token_lifetime` を `24h`、`session_duration` を `730h` 程度に延長しておくと再認証の発生頻度を抑えられます。

---

## プライバシー・サニタイズについて
本公開リポジトリには **個人情報・API キー・トークン・独自ドメイン・Cloudflare アカウント ID・ブラウザプロファイル・セッション情報は一切含まれていません**。すべての環境依存値はプレースホルダまたは環境変数化されています。

## ライセンス
Apache-2.0（[`LICENSE`](./LICENSE) を参照）。
