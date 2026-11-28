# codex-bridge-antigravity

[English](README.md) | [繁體中文](README.zh-TW.md) | [简体中文](README.zh-CN.md) | [日本語](README.ja.md)

**HolyBear Windows x64 安裝模板 v0.1.1-holybear** — [下載安裝包](https://github.com/HolyBearTW/codex-bridge-antigravity/releases/tag/v0.1.1-holybear)。新版包含 Powertools／agy-fast 安裝工具，以及隨聊天模型切換的輕量記憶整理。

輕量級本機 OpenAI Responses API 橋接器，將 Google Antigravity 官方 CLI (`agy`) 無縫整合至 OpenAI Codex（支援 Desktop 與 CLI），同時完整保留原生 GPT 模型的路由與認證機制。

![Codex 模型選單顯示原生 GPT 與 Antigravity 模型](assets/model-selector.png)

---

## 專案概述

OpenAI Codex 的 WebSocket 與 HTTP 端點設定屬於 **Provider 層級**（供應商層級），而非個別模型層級。因此，`codex-bridge-antigravity` 在本機建立了一套智慧反向路由器：

- **原生 GPT / Codex 模型**：原樣轉發給官方 ChatGPT / Codex 後端，沿用您 Codex 現有的 Bearer 登入憑證與 Session。
- **Antigravity 模型（`antigravity/*`）**：由本機路由器攔截，轉譯為官方 `agy` CLI 命令並以 `stream-json` 事件串流方式執行，再包裝回標準 OpenAI Responses SSE/WebSocket 格式。

這讓您在同一個工作區與同一個 Codex 模型選單中，能自由且無縫地在 GPT 與 Gemini 模型間切換。

```
┌─────────────────────────────────────────────────────────────┐
│                        Codex Client                         │
└──────────────────────────────┬──────────────────────────────┘
                               │
                               ▼ (Provider 路由: 127.0.0.1:17842)
┌─────────────────────────────────────────────────────────────┐
│                  codex-bridge-antigravity                   │
│                                                             │
│   ┌───────────────────────────┐   ┌─────────────────────┐   │
│   │   原生 GPT / Codex 模型   │   │   antigravity/*     │   │
│   └─────────────┬─────────────┘   └──────────┬──────────┘   │
└─────────────────┼────────────────────────────┼──────────────┘
                  │                            │
                  ▼                            ▼
┌──────────────────────────────────┐   ┌──────────────────────┐
│  官方 OpenAI/ChatGPT 後端        │   │ Google Antigravity   │
│  (原生 Bearer Token 透傳)        │   │ 官方 CLI (`agy`)     │
└──────────────────────────────────┘   └──────────────────────┘
```

---

## 主要特點

- **零干擾雙向共存**：原生 GPT 模型依舊直連官方後端，完全不會被傳入 Antigravity。
- **動態模型目錄同步**：自動從 `agy models` 即時讀取可用模型（如 Gemini 3.8 Flash、Gemini 3.8 Pro）。
- **修復 Codex 切換模型錯誤**：修正模型目錄中的 `use_responses_lite = false`，徹底解決切換到 Antigravity 模型時 Codex 前端帳號驗證崩潰的問題。
- **對話歷程壓縮（Compaction）**：完整實作 `/v1/responses/compact` 端點，符合 OpenAI Compact API 規格，對話過長時能自動完成摘要總結。
- **一鍵安裝與安全復原**：`setup` 自動備份並設定 `~/.codex/config.toml`；隨時可透過 `disconnect` 指令完全還原。

### 圖片輸入

Antigravity 模型路由會宣告 `input_modalities: ["text", "image"]`。本機圖片會以私有副本存放於 `~/.codex-bridge-antigravity/cache/images`，讓 `agy` 能讀取，並在主要回合前執行必要的讀圖預檢。橋接器支援 `data:image/...;base64,...`、`file://...`、本機檔案路徑與 HTTPS 圖片 URL；原生 GPT 路由維持不變。

---

## 前置需求

- **Node.js**：`>= 22.15`
- **Google Antigravity CLI (`agy`)**：已安裝並完成官方帳號登入（執行 `agy models` 需能列出模型）。
- **OpenAI Codex**：已安裝 Codex Desktop 或 Codex CLI。

---

## 快速開始

### Windows x64 安裝

從上方 Release 下載 `codex-bridge-antigravity-v0.1.1-holybear-windows-x64.zip` 並解壓縮，在解壓縮後的資料夾執行：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/install-windows.ps1 -Workspace 'C:\path\to\your-project' -EnableMemoryRouting
npm run plugins:install
```

先以自己的 ChatGPT 與 Google 帳號登入 Codex 與官方 `agy`。安裝器會核對 x64 啟動器的 SHA-256，並建立目前使用者的背景服務。`-EnableMemoryRouting` 會啟用記憶功能：Gemini 聊天優先使用 Flash，GPT 聊天優先使用 GPT-6-Luna；額度不足時會改用另一方並消耗其額度。若要沿用原本的記憶設定，省略此參數。

若這台電腦已從其他資料夾安裝橋接服務，先在原資料夾執行 `node src/cli.mjs disconnect`，再安裝新版。完成後重新開啟 Codex；Powertools 的介面會在重新開啟 Antigravity 後載入。開啟 `http://127.0.0.1:17842/usage` 可查看 Antigravity 額度。

### 1. 檢測與診斷

複製此專案並檢測本機環境：

```bash
git clone --branch v0.1.1-holybear https://github.com/HolyBearTW/codex-bridge-antigravity.git
cd codex-bridge-antigravity

# 執行自動化回歸測試
npm test

# 診斷 agy 與 Codex 本機設定路徑
node src/cli.mjs doctor
```

### 2. 啟動本機守護程序（Daemon）

啟動橋接伺服器（預設監聽連接埠 `17842`）：

```bash
node src/cli.mjs serve --cwd "$PWD"
```

在另一個終端機視窗測試端點：

```bash
# 健康檢查
curl http://127.0.0.1:17842/healthz

# 查詢模型目錄
curl http://127.0.0.1:17842/v1/models

# 測試生成回答
curl http://127.0.0.1:17842/v1/responses \
  -H 'content-type: application/json' \
  -d '{"model":"antigravity/gemini-3.8-flash-low","input":"Reply with exactly AGY_OK"}'
```

### 3. 整合至 Codex

將橋接器寫入 Codex 設定檔中：

```bash
node src/cli.mjs setup --cwd "$PWD" --replace-codex-route
```

重新啟動 Codex Desktop 應用程式或重新開啟 Codex CLI。現在模型選單中除了原生的 GPT 模型外，還會出現 `Gemini 3.8 Flash ...` 模型可供選取。

### 4. 安裝 Antigravity 外掛（Windows，可選）

整合 [Agy Powertools](https://github.com/WhiteBr1ck/agy-powertools) 與 [agy-fast](https://github.com/INK-Q/agy-fast)：

```powershell
npm run plugins:install
# 若橋接器使用特定 agy 執行檔：
npm run plugins:install -- -AgyPath 'C:\path\to\agy.exe'
```

安裝腳本下載兩個專案並執行各自的官方安裝器，備份 Codex 與 Antigravity 設定至 `backups/agy-plugins-*`，再驗證並啟用外掛。已有本機原始碼時，可傳入 `-PowertoolsSource` 與 `-FastSource`，省略下載。

- **Powertools**：在 Antigravity 介面提供上下文、用量統計與會話功能，可統計桌面端與 CLI 記錄。重新開啟 Antigravity 後載入；這些介面元件顯示於 Antigravity。
- **agy-fast**：安裝原生外掛，並透過 `codex mcp add agy-fast` 登記到 Codex，提供批次搜尋、編輯、符號大綱、區段讀取與檢查工具。若 Codex 尚未載入 MCP，請重新開啟工作階段；呼叫時傳入當前工作區的絕對 `cwd`。

橋接器由 Codex 執行工具。安裝器會加入附帶的 `codex-bridge.local.md` 規則，讓 AGY 經由本回合提供的 Codex 工具呼叫 agy-fast。既有橋接服務可繼續運行，新啟動的 AGY 工作階段會讀取外掛。安裝不會強制關閉客戶端。

### 背景記憶模型路由

在橋接器 `config.json` 加入以下設定，讓記憶擷取與整理隨來源聊天切換供應商：

```json
"memoryRouting": {
  "enabled": true,
  "geminiModel": "antigravity/gemini-3.8-flash",
  "gptModel": "gpt-6-luna"
}
```

Gemini 聊天優先使用 Flash；GPT 聊天優先使用 GPT-6-Luna。記憶請求使用低推理強度與 Standard 服務，與前景的高階模型分開。額度拒絕時，將同一份請求改送另一方的輕量模型；這可能消耗另一方的額度。兩方都不足時回報可重試錯誤，讓 Codex 保留工作並依原有記憶排程重試。

路由使用 Codex 的記憶工作中繼資料及本機工作資料庫，並在每次請求讀取來源聊天目前的模型；切回 GPT 後即恢復優先使用 GPT。`/healthz` 的 `memory_routing` 與 `memory_model_route` 日誌可查看實際路由。

建議在 Codex 的 `[memories]` 設定 `extract_model = "gpt-6-luna"` 與 `consolidation_model = "gpt-6-luna"`，使客戶端也使用輕量模型的上下文規格。Codex 自身仍可能因帳戶額度保護而延後啟動背景工作；橋接器的跨供應商切換在收到記憶請求後生效。

### 5. 取消整合與還原

若想還原至執行 `setup` 前的 Codex 設定，隨時執行：

```bash
node src/cli.mjs disconnect
```

---

## 執行模式

執行 `serve` 時，可透過 `--mode` 指定 AGY 的工作模式：

- **`accept-edits`（預設）**：AGY 會在指定工作區內自動執行其程式修改與工具呼叫。
- **`plan`（唯讀規劃模式）**：僅進行規劃與診斷，不更動工作區檔案：
  ```bash
  node src/cli.mjs serve --cwd "$PWD" --mode plan
  ```

---

## 環境變數與設定檔

設定檔案預設存放在 `~/.codex-bridge-antigravity/`。

可透過下列環境變數自訂路徑與連接埠：

| 環境變數 | 說明 | 預設值 |
|---|---|---|
| `PORT` | 橋接器 HTTP/WebSocket 連接埠 | `17842` |
| `AGY_PATH` | 官方 `agy` 執行檔路徑 | 自動從 `$PATH` 搜尋 |
| `CODEX_HOME` | Codex 設定目錄 | `~/.codex` |
| `CODEX_ANTIGRAVITY_HOME` | 橋接器狀態存放目錄 | `~/.codex-bridge-antigravity` |

---

## 常見問題與排除

- **Codex 切換模型時報錯 (`use_responses_lite`)**：本版本已將模型規格中的 `use_responses_lite` 設為 `false`，避免 Codex upstream 驗證被拒絕。
- **連接埠衝突**：若 `17842` 已被其他本機代理（如 Freebuff 或其他服務）佔用，可指定 `PORT=17845 node src/cli.mjs serve`，並重新執行 `setup`。
- **AGY 授權失效**：若收到認證錯誤，請在終端機執行 `agy auth` 於瀏覽器中重新授權 Google 帳號。

---

## 合規與免責聲明

`codex-bridge-antigravity` 是一個獨立、非商業性的個人本機開發輔助工具，旨在供開發者於本機 (`localhost`) 串接自己已獲官方授權之帳號與憑證。

- 本專案與 OpenAI 或 Google 無官方隸屬、背書或贊助關係。
- 透過橋接器傳送的所有請求，均使用使用者自己的憑證與配額。
- 請勿將本工具用於多租戶公開架設、轉售服務、或違反平台服務條款之未授權模型蒸餾與擷取行為。

---

## 授權條款

本專案採用 [MIT License](LICENSE) 授權 © 2026 Jakevin
