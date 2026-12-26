# Vibe Browser MCP Enhanced（公式ベース機能拡張・セルフホスト版）

[English README is here (README.md)](./README.md) | **AI エージェント向け導入手順**: [AGENTS_INSTALL.md](./AGENTS_INSTALL.md)（エージェント自動導入用プレイブック・安定参照先一覧 / [llms.txt](./llms.txt)）

[`@vibebrowser/mcp`](https://www.npmjs.com/package/@vibebrowser/mcp) (`0.3.6`, Apache-2.0) をベースに大幅な機能拡張・安定化を施し、**自宅 PC のセルフホストだけで主機能を完結できる独立パッケージ**として再構成した非公式サーバーです（`node_modules/@vibebrowser/mcp` への上書きを行わないため、上流更新による競合・消失が発生しません）。

複数エンジン並列検索、長文ページのロスレス HTTP 読込、YouTube フルバンドル取得、OOPIF iframe 検査、複数タブ一括抽出、メディア解析、リレー接続の安定化など、主要機能はすべて **ローカル PC 単体** で動作します。**Keenable** や **TinyFish** などの外部リモート MCP、および **Cloudflare Zero Trust MCP Portal / OAuth Gateway** は、必要な人だけが任意で追加できるオプション構成としています。

---

## 上流 `@vibebrowser/mcp` からの主な拡張点

- **PC セルフホスト完結（外部クラウド不要）**:
  - **ウェブアーカイブ機能群 (`research_archive_lookup`, `research_archive_read`, `research_archive_diff`, `research_archive_local`)**: Arquivo.pt（`textsearch`＋長期消滅ページ向け CDX `status:200` 救済）・Wayback Machine CDX・Common Crawl Index（サーキットブレーカー付き）・Megalodon・Ghostarchive を並列キャッシュ探索。マルチプロバイダ自動フェイルオーバー・リダイレクト遷移先毎の DNS SSRF 検証（`redirect: 'manual'`）・Common Crawl WARC バイトレンジ展開・BM25/`offset` ページネーション・Lv.2 実ブラウザ描画エスカレーション（CAPTCHA 時は自動突破せず安全停止）・O(n log n) Patience 差分比較（`after: "live"` 対応）・ローカル MHTML 省メモリ索引/全文検索/保存（`VIBE_ARCHIVE_DIR`、任意の Wayback SPN2 は `IA_ACCESS_KEY`/`IA_SECRET_KEY`）。
  - `research_efficient_read`: 1〜12 URL をタブ起動なしで匿名 HTTP 読込（DNS 固定・BM25 抜粋・`offset` + `matchMode` (`excerpt` | `section` | `slice`) による長文ロスレス読込・`archiveFallback: true` リンク切れ自動救済・YouTube バンドル対応）。
  - `research_multi_search`: 最大4検索エンジン（`google`, `bing`, `brave`, `startpage`, `yahoo`）を専用バックグラウンドタブで検索。FIFO キュー・同一クエリ統合・60 秒キャッシュ付き。
  - `web_fetch` / YouTube InnerTube 統合: 本文優先の高速抽出（マルチ語 BM25 `extract` フォールバック・`archiveFallback: true` 自動アーカイブ救済・バイナリ流出ガード・RFC 9111 `304 Not Modified` CDN 画像再検証）に加え、YouTube のメタ情報・チャプター・タイムスタンプ付き字幕・上位コメントをタブなしで 1 コール取得。
  - `research_budget_status`: 任意でローカル設定した Keenable / TinyFish API キーの無料枠残高を OAuth 再同意不要・読み取り専用（\$0・60 秒キャッシュ）で照会（キー本体や PII は非出力）。
  - `research_extract_batch`: 最大6タブに対し `modes[]`（`article`, `links`, `images`, `tables`, `headings`, `search`, `metadata`, `media`, `frames`, `text`）を 1 コールで一括抽出。
  - `frame_*` / `frame_json_capture`: OOPIF クロスオリジン iframe 検査および読み取り専用 JSON キャプチャ。
  - `research_media_inspect`: 公開画像・PDF・音声・動画のメタ情報・区間シーク・OCR（`ffmpeg` / `ffprobe` / `python` を環境変数または `PATH` で指定可能）。
  - `auth_status` / `auth_ensure`: セッション切れを検知し、パスワードを一切読み取らずにログイン画面を前面表示して手動ログインを支援（対象サービスは `overlay/dist/auth-recovery-policy.json` で任意設定・既定は空配列 `services: []`）。
  - **ハードウェア・ブラウザ監視ツール群**: `get_hardware_metrics` / `get_gpu_status` / `get_browser_metrics` 等の読み取り専用メトリクス（ローカル監視デーモン併用時に `adaptive-concurrency.mjs` が参照）。
  - **ツールプロファイル（`full` / `core` / `research`）**: `x-vibe-profile` ヘッダーまたは `?profile=` クエリで公開ツール数を切替。
  - **MCP タブ自動ライフサイクル管理＆メイン音声保護**:
    - `tab-ledger.mjs`（`McpTabLedger`）: `new_page` 由来のバックグラウンド調査タブだけを厳密追跡（Fail-Closed）し、無操作 TTL（既定 20 分）・上限 LRU（既定 6 タブ）で自動クローズ。ユーザーがアクティブ化（`[ACTIVE]`）または `switch_to_page` したタブは自動的にユーザー所有へ永久昇格し保護（再起動耐性あり、`VIBE_TAB_LEDGER_*` で調整可）。
    - `multi-search-server.mjs`: バックグラウンド検索タブが Google `/sorry/index` 等の既知チャレンジ画面へ遷移しても未アクティブのまま安全に自動クローズし、ゾンビタブ残留を防止。
    - `adaptive-concurrency.mjs` / `scripts/Set-VibeBackgroundPriority.ps1`: dGPU に加え内蔵 GPU（AMD iGPU 等）の 3D エンジン・VRAM 逼迫を検知してブラウザ並列度を自動制限（`igpu_pressure`）し、裏方ブラウザのプロセス優先度を `BelowNormal`（Priority 6）へ降格することでメインブラウザの再生音声途切れを防止。
  - **接続安定化**: リレー再接続耐性、決定的な `tools/list` ソート、タブスケジューラのレーン分離に加え、上流 PR #162 のリモートリレー生存監視契約（`extension_reconnecting` 10 秒猶予待機・`unknown_session`/4004 切断判別・`RelayRequestError.errorCode` 保持・3 秒ディスパッチャ経路 `probeExtensionResponsive()` / `measureExtensionState()`）を統合。

---

## ディレクトリ構成

```text
vibe-browser-mcp-enhanced/
├── overlay/dist/                          # @vibebrowser/mcp@0.3.6 に上書きする拡張・改良モジュール群
├── installer/
│   ├── VibeBrowserMcpEnhanced.iss         # Inno Setup 7 製 Windows GUI インストーラー定義（日本語/英語・管理者権限不要）
│   └── Build-Installer.ps1                # VibeBrowserMcpEnhanced-Setup-0.3.6.exe と SHA256SUMS.txt を生成
├── scripts/
│   ├── install-overlay.ps1                # Windows 向けワンコマンド CLI 導入スクリプト（上流導入＋オーバーレイ適用）
│   ├── Start-LocalHttpMcp.ps1             # ローカル Streamable HTTP MCP 起動スクリプト（127.0.0.1:8788/mcp）
│   ├── Set-VibeBackgroundPriority.ps1     # 裏方ブラウザ優先度を BelowNormal へ降格（メイン音声途切れ防止）
│   ├── Check-VibeLocalHealth.mjs          # ローカル HTTP MCP・アーカイブ・予算機能疎通プローブ
│   ├── Set-ResearchProviderKeys.ps1       # 任意：Keenable / TinyFish / IA SPN2 キーの NTFS ACL 保護保存
│   ├── Select-VibeLocalSession.mjs        # アクティブなリレーセッション選択ヘルパー
│   ├── Test-VibeRelayHealth.mjs           # リレー疎通確認スクリプト
│   └── Test-VibeHttpHealth.mjs            # HTTP MCP 疎通確認スクリプト
├── optional/
│   ├── remote-mcp-addons/
│   │   ├── mcp_config.selfhosted.example.json    # PC ローカル完結の MCP 設定例
│   │   ├── mcp_config.with-addons.example.json   # Keenable / TinyFish を任意追加する設定例
│   │   └── vibe-browser-research-SKILL.md        # エージェント向けルーティングスキル雛形
│   ├── cloudflare-oauth-gateway/                 # 任意：Cloudflare Workers OAuth 2.1 ゲートウェイ雛形（単体テスト 23 件同梱）
│   └── quality-audit/                            # 構文・不変条件・TabLedger/iGPU テスト＆Opengrep ルール集
├── .github/workflows/ci.yml                      # GitHub Actions CI（自動テスト・検証ワークフロー）
├── AGENTS_INSTALL.md                             # AI エージェント専用導入プレイブック＆安定一次資料リスト
├── llms.txt                                      # AI エージェント向けルートインデックス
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

### 1. インストール

#### 方法 A：Windows GUI インストーラー（新規導入におすすめ）
1. [GitHub Releases](https://github.com/hexahydroc-420/vibe-browser-mcp-enhanced/releases) から `VibeBrowserMcpEnhanced-Setup-0.3.6.exe` をダウンロードします（必要に応じて `SHA256SUMS.txt` でハッシュ照合）。
2. インストーラーを実行します（管理者権限不要・`%LOCALAPPDATA%\vibe-browser-mcp-enhanced` へ導入し、上流 `@vibebrowser/mcp@0.3.6` 導入＋オーバーレイ適用・スタートメニュー登録・公式拡張機能ページへの 1 クリック誘導まで自動で行います）。
   - ※未署名の個人 OSS ビルドのため、初回起動時に Windows SmartScreen 警告が出る場合があります（`詳細情報` → `実行` で進めるか、Inno Setup 6/7 を使って `.\installer\Build-Installer.ps1` でソースから自前ビルドできます）。

#### 方法 B：ソースからの CLI 導入
```powershell
git clone https://github.com/hexahydroc-420/vibe-browser-mcp-enhanced.git
cd vibe-browser-mcp-enhanced
powershell -ExecutionPolicy Bypass -File .\scripts\install-overlay.ps1
```
既定では `%LOCALAPPDATA%\vibe-browser-mcp-enhanced` に導入されます。別フォルダへ入れる場合は `-InstallDir "C:\Apps\vibebrowser-mcp"` を指定してください。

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
環境変数はすべて任意です。未指定時は `PATH` や OS の一時ディレクトリなど安全な既定値が使用されます。

| 環境変数 | 既定値 | 用途 |
| --- | --- | --- |
| `VIBE_FFMPEG_PATH` | `ffmpeg` | 音声・動画解析用 `ffmpeg` パス |
| `VIBE_FFPROBE_PATH` | `ffprobe` | メディアメタ情報取得用 `ffprobe` パス |
| `VIBE_PYTHON_PATH` | `python` | PDF / 画像処理用 Python パス |
| `VIBE_TRANSIENT_DIR` | `<os.tmpdir>/vibe-mcp-transient` | メディア解析用の一時作業ディレクトリ |
| `VIBE_ARCHIVE_DIR` | `<os.tmpdir>/vibe-mhtml-archives` | ローカル MHTML アーカイブ保存先 |
| `VIBE_EVIDENCE_DIR` | `<os.tmpdir>/vibe-research-evidence` | 公開ニュース取得キャッシュ保存先 |
| `VIBE_LOCAL_SEARCH_MODE` | `enabled` | ローカル検索（`research_multi_search`）の制御モード：`enabled`（セルフホスト単体既定）、`fallback`（外部検索 MCP 併用時に `fallbackReason` 指定を要求）、`disabled`（無効化）。`Start-LocalHttpMcp.ps1 -LocalSearchMode fallback` でも指定可 |
| `VIBE_RESEARCH_SECRETS_FILE` | `~/.config/vibe-browser/research-providers.json` | 任意の Keenable / TinyFish / IA SPN2 キー JSON パス（環境変数 `KEENABLE_API_KEY`・`TINYFISH_API_KEY`・`IA_ACCESS_KEY`・`IA_SECRET_KEY` でも指定可） |
| `VIBE_TAB_LEDGER_TTL_MS` | `1200000`（20 分） | 非アクティブな MCP 所有調査タブを自動クローズするまでの無操作 TTL |
| `VIBE_TAB_LEDGER_MAX_OPEN` | `6` | MCP 所有調査タブの同時上限（超過時は未使用最古から LRU 回収） |
| `VIBE_LOCAL_AUTH_TOKEN` | *（未設定）* | 任意のローカル Bearer 認証トークン（設定時は `Authorization: Bearer <token>` が必須。`Start-LocalHttpMcp.ps1 -AuthToken` でも指定可） |
| `VIBE_CLOUD_SSH_HOST` | *（無効）* | 任意の外部 SSH オフロード先ホスト名 |

### 動作・品質検証テスト
ローカル検証（および GitHub Actions CI の **Ubuntu / Windows 両ランナー**）を以下のコマンドで実行できます。
```powershell
node --test .\optional\quality-audit\test-overlay-invariants.mjs
node --test .\optional\quality-audit\test-tab-ledger-and-igpu.mjs
node --test .\optional\quality-audit\test-core-research-and-security.mjs
node --test .\optional\cloudflare-oauth-gateway\tests\*.test.mjs
node .\scripts\Check-VibeLocalHealth.mjs
```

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

## ブラウザ分離運用と長期保守対象
通常の Chrome・Edge での日常ブラウジングと環境を分離するため、作者は **Microsoft Edge Beta を Vibe Browser 専用ブラウザとして割り当てて運用** しています（ログイン情報の初回登録など一部操作のみ手動で実施）。

- **動作対象**: 本オーバーレイおよび拡張機能は、基本的に Chromium 系ブラウザ（Chrome / Edge / Brave 等）で広く動作する想定です。
- **長期運用・保守の基準環境**: 作者による継続的な動作確認・運用保守は **Microsoft Edge Beta** を基準として行っています。
- **バックグラウンド非表示運用（4t Tray Minimizer）**: 作者の運用では、普段は **4t Tray Minimizer** で Edge Beta をタスクトレイへ格納しています。これにより普段はバックグラウンド非表示で PC 操作を極力邪魔せず、ログイン登録などが必要なときだけスムーズに手動操作へ切り替えられる運用を実現しています。
- **専用ブラウザ分離の利点**: 個人プロファイル・Cookie の分離に加え、メインブラウザの再生音声を保護する優先度降格（`scripts/Set-VibeBackgroundPriority.ps1`）や内蔵 GPU（iGPU）へのオフロードを専用ブラウザ単体に安全適用できます。

## セキュリティ・運用上の注意点
- **独立パッケージ方式＆起動時 SHA-256 整合性チェック**: 上流 Apache-2.0 の実行エントリポイント一式を同梱した独立パッケージ（`package.json` / `NOTICE` / `overlay/dist/*`）のため、上流 `@vibebrowser/mcp` の更新で改造が上書き・消失することはありません。`Start-LocalHttpMcp.ps1` は起動時に `runtime-manifest.json` で主要ファイルの SHA-256 を自動検証します（互換用途に `-LegacyOverlay` モードも維持）。
- **上流ベースバージョン（`@vibebrowser/mcp@0.3.6`）**: 上流側の修正は意図的な差分マージで取り込む設計です。
- **ローカル待ち受け（`127.0.0.1:8788`）の境界**: 既定ではローカル単体利用の利便性のためループバック待ち受けに認証トークンを設定していません。同一 PC 上の他プロセスからのアクセスを制限したい場合は、`VIBE_LOCAL_AUTH_TOKEN` 環境変数（または `scripts/Start-LocalHttpMcp.ps1 -AuthToken`）で Bearer 認証を有効化できます。外部公開する場合は必ず Cloudflare Tunnel＋Cloudflare Access 等の認証を前段に配置してください。
- **プロンプトインジェクション対策**: ログイン済みブラウザを操作する特性上、閲覧先ページの悪意ある指示による被害を防ぐため、専用プロファイルへの分離・高リスクな金融/管理アカウントの非ログイン・送信や購入操作の人間確認を徹底してください。
- **公式拡張機能の権限とプライバシー**: Chrome Web Store 配布の公式 Vibe Browser 拡張機能は広範なブラウザ権限（`debugger`・タブ・全サイトアクセス等）を要求します。導入前に上流のプライバシーポリシー（`https://vibebrowser.app/privacy`）をご確認ください。

## ライセンスと自由な再改造・再配布
上流 `@vibebrowser/mcp` に合わせ、**Apache-2.0** ライセンスで公開しています（[`LICENSE`](./LICENSE) を参照）。

- **作者への事前確認・連絡は一切不要です**: Apache-2.0 の標準条件（著作権表示・LICENSE 同梱・変更点の明記）を満たす限り、フォーク・再改造・再配布・商用利用・独自ビルドの公開などを自由に行っていただいて構いません。
- **公式拡張機能本体について**: Chrome Web Store 等で配布されている公式 Vibe Browser 拡張機能本体は上流の配布規約・ライセンスに従うため、本リポジトリには同梱・再配布していません。
