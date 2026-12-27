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
├── config/sources.json                  # 新聞來源清單（EN / JA / KO / ZH）
├── data/
│   ├── news.json                        # 近 30 日活躍新聞
│   ├── gdrive-index.json                # Google Drive 歸檔索引
│   └── archive/YYYY-MM.json             # 按月保留嘅舊聞
├── scripts/
│   ├── fetch_and_translate.py           # 抓 RSS + 廣東話翻譯 + 分流舊聞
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
