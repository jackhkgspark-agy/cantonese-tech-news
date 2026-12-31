# AI・IT 廣東話日報

一個專為 **GitHub Pages + GitHub Actions** 設計嘅每日 AI / IT 新聞網站：
- **任何語言 → 香港廣東話**：支援英文、日文、韓文、中文等全球 RSS / Hacker News 來源，自動改寫成自然香港廣東話（保留 `AI`、`LLM`、`GPU`、`API` 等常用英文術語）。
- **隨時 Refresh**：網站右上角可即時抓取最新新聞，亦可用 Fine-grained PAT 一撳遠端觸發 GitHub Actions 永久寫入 Repo。
- **保留舊聞 & 搜尋**：活躍新聞存於 `data/news.json`，過期舊聞自動按月分檔至 `data/archive/YYYY-MM.json`。
- **太舊歸檔至 Google Drive**：內建 `archive-to-gdrive.yml` 每月自動轉出 JSON + 廣東話 Markdown 上傳到你嘅 Google Drive；亦可直接喺網頁一撳下載（MD / JSON / CSV）。

---

## 目錄結構

```text
├── index.html                           # GitHub Pages 靜態網站主頁
├── styles.css                           # 報章風格樣式（支援深／淺色模式）
├── app.js                               # 閱讀、切換雙語、即時 Refresh、搜尋、匯出
├── package.json                         # npm 指令（零依賴：export / merge / status）
├── config/sources.json                  # 新聞來源清單（EN / JA / KO / ZH）
├── data/
│   ├── news.json                        # 近 30 日活躍新聞
│   ├── translations-cache.json          # 人工 / Antigravity 廣東話翻譯快取（永久保留）
│   ├── pending-translations.json        # 待翻譯 batch 檔案（由指令匯出）
│   ├── gdrive-index.json                # Google Drive 歸檔索引
│   └── archive/YYYY-MM.json             # 按月保留嘅舊聞
├── scripts/
│   ├── fetch_and_translate.py           # 抓 RSS + 廣東話翻譯 + 保護快取 + 分流舊聞
│   ├── manual_translations.mjs          # 零 API 費用 export / validate / merge 工具
│   ├── archive_to_gdrive.py             # 上傳舊聞至 Google Drive
│   └── requirements.txt
└── .github/workflows/
    ├── fetch-news.yml                   # 每日定時 + 手動觸發更新新聞
    ├── archive-to-gdrive.yml            # 每月自動 + 手動歸檔去 Google Drive
    └── deploy-pages.yml                 # 自動部署 GitHub Pages
```

---

## 上線設定（5 分鐘）

### 1. 推上 GitHub 並開啟 GitHub Pages
1. 建立一個 **Public repo**（免費版 GitHub Pages 要求 Public）。
2. 將本專案所有檔案 push 到 `main`。
3. 進入 **Settings → Pages → Build and deployment**，Source 揀 **GitHub Actions**。

### 2. 設定廣東話翻譯引擎（推薦 Gemini API）
喺 Repo 嘅 **Settings → Secrets and variables → Actions → Secrets** 新增以下其中一組：

| Secret 名稱 | 用途 | 備註 |
|---|---|---|
| `GEMINI_API_KEY` | **推薦**，用 Gemini 2.5 Flash 譯做最自然香港廣東話 | 可到 Google AI Studio 申請免費額度 |
| `OPENAI_API_KEY` | 選填，可配 `OPENAI_BASE_URL` / `OPENAI_MODEL` 變數使用 OpenAI / Groq / OpenRouter | 若未填 `GEMINI_API_KEY` 先會用 |

> 如果兩組都暫時唔填，`fetch_and_translate.py` 都會自動改用免費嘅 Google Translate `tl=yue` 後備，確保新聞仍然轉成廣東話。

### 3. 設定 Google Drive 自動歸檔（選填）
喺 Google Drive 建立一個歸檔資料夾，複製網址最後面嗰段 **Folder ID**，並喺 GitHub Secrets 加入：

**方案 A：OAuth Refresh Token（建議個人 Google Drive）**
- `GDRIVE_FOLDER_ID`
- `GDRIVE_CLIENT_ID`
- `GDRIVE_CLIENT_SECRET`
- `GDRIVE_REFRESH_TOKEN`

**方案 B：Service Account**
- `GDRIVE_FOLDER_ID`（記得將呢個資料夾 Share 畀 Service Account email 並畀編輯權限）
- `GDRIVE_SERVICE_ACCOUNT_JSON`（整份 JSON 內容）

**可選 Repository Variables：**
- `ARCHIVE_AFTER_DAYS`：幾多日當舊聞移入 `data/archive/`（預設 `30`）
- `PRUNE_ARCHIVED_LOCAL`：上傳 Drive 後係咪順便由 repo 移除超舊檔案（預設 `false`）
- `KEEP_LOCAL_MONTHS`：就算開啟 prune，至少喺 repo 保留幾多個月（預設 `3`）

### 4. 修改新聞來源
直接編輯 `config/sources.json`，可以任意加入英文、日文、韓文、法文、德文、中文 RSS feed。

---

## 零 API 費用模式（`manual-agent-batch` / Google Antigravity）

唔想申請或付費比 Gemini / OpenAI API？可以直接用你嘅個人 **Google Antigravity（AI Pro 訂閱）** 幫手將新聞譯成自然香港廣東話。所有譯好嘅內容會存喺 `data/translations-cache.json`，以後 GitHub Actions 每日自動抓新聞時會**自動保護快取，唔會覆蓋走你嘅靚翻譯**。

> 呢個模式完全唔需要 `npm install`（零外部依賴，只要有 Node.js 18+ 就用得）。

### 快速指令

| 指令 | 作用 |
|---|---|
| `npm run check-translations` | 睇而家有幾多篇新聞、幾多篇已快取、仲有幾多篇待翻譯 |
| `npm run export-untranslated` | 將 `data/news.json` 入面**全部未入快取**嘅新聞（包括未譯同舊機翻，未譯會排最前）匯出到 `data/pending-translations.json` |
| `npm run export-untranslated -- --limit 20` | 每次只匯出頭 20 篇（推薦！分批譯快啲、品質更穩） |
| `npm run export-untranslated -- --only-untranslated` | 只匯出仲係原文未譯嘅新聞 |
| `npm run merge-translations` | 驗證 `data/pending-translations.json` 入面嘅翻譯（檢查 `titleYue`、`summaryYue`、`category`），安全寫入 `data/translations-cache.json`、同步更新 `data/news.json`，並由 pending 檔移除已合併項目 |
| `npm run merge-translations -- path/to/batch.json` | 從指定 JSON 檔案（支援 Array、`{ items: [...] }` 或 `{ "<id>": {...} }` 格式）驗證並合併 |
| `npm run merge-translations -- --dry-run` | 只做驗證，唔會改動任何檔案 |

> **安全保證**：只要有一條翻譯缺欄位、分類唔啱、ID 重複或者搵唔到對應文章，`npm run merge-translations` 會即時報錯並停止，**唔會寫爛 `translations-cache.json` 或 `news.json`**。未填嘅空白項目會自動保留喺 pending 檔，方便你分批完成。

### 直接貼入 Google Antigravity 嘅 Prompt

想用 Antigravity 譯最新一批時，開住呢個 repo，直接複製下面成段貼入對話框：

```text
請用 manual-agent-batch 模式幫我免費翻譯待處理嘅新聞去自然香港廣東話，唔好呼叫任何外部翻譯 API：

1. 先執行 `npm run export-untranslated -- --limit 25`（如果 `data/pending-translations.json` 入面已經有未完成項目，就直接用現有嗰份）。
2. 逐篇閱讀 `data/pending-translations.json` 嘅 `items`，將每篇改寫成地道、自然、易睇嘅香港廣東話（用「嘅、係、冇、咗、啲、佢、嚟、點解、點樣、而家、同埋、但係」，唔好用書面普通話；保留 AI、LLM、GPU、API、Agent、OpenAI、RAG、Kubernetes、NVIDIA 等常用英文術語；忠於原文唔好老作數據）。
3. 幫每一篇填好：
   - `titleYue`：簡潔有力廣東話標題（建議 18-32 字）
   - `summaryYue`：2 句清楚導讀
   - `category`：必須係以下 6 個之一：`AI 模型`、`開發工具`、`硬件晶片`、`網絡安全`、`商業動態`、`開源`
   - （選填）`contentYue`：分段詳細廣東話內文（用 `\n\n` 分段）
   - （選填）`keyPointsYue`：2-4 點簡短重點字串陣列
4. 直接填返入 `data/pending-translations.json`（保留原 `id`；未譯嘅可以留空）。
5. 執行 `npm run merge-translations` 驗證同合併入 `data/translations-cache.json` 同 `data/news.json`（如果驗證報錯就修正到通過為止）。
6. 執行 `npm run check-translations` 確認狀態，檢查 `data/news.json` 係合法 JSON、網站可直接部署。
7. 用簡短廣東話總結今批譯咗幾多篇、仲剩幾多篇未入快取，然後 commit（例如 `chore: add manual-agent-batch Cantonese translations`）並 push 去 GitHub。
```

如果你想一口氣執晒某批「完全未譯」嘅新聞，只需將第 1 步改成：
`npm run export-untranslated -- --only-untranslated --limit 25`

