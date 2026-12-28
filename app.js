(() => {
  const STORAGE_KEYS = {
    theme: "ctd_theme",
    viewMode: "ctd_view_mode",
    bookmarks: "ctd_bookmarks",
    liveCache: "ctd_live_cache",
    settings: "ctd_settings",
  };

  const DEFAULT_SETTINGS = {
    geminiKey: "",
    ghRepo: "",
    ghBranch: "main",
    ghToken: "",
    archiveDays: 30,
    gdriveFolderUrl: "",
    customRss: "",
  };

  const LANG_LABELS = {
    EN: "英文",
    JA: "日文",
    KO: "韓文",
    ZH: "中文",
    FR: "法文",
    DE: "德文",
  };

  const state = {
    tab: "today",
    viewMode: localStorage.getItem(STORAGE_KEYS.viewMode) || "yue",
    category: "ALL",
    langFilter: "ALL",
    search: "",
    updatedAt: "",
    translationEngine: "載入中",
    activeArticles: [],
    archiveArticles: [],
    liveArticles: readJSON(STORAGE_KEYS.liveCache, []),
    availableMonths: [],
    gdriveIndex: { updated_at: "", folder_id: "", files: [] },
    bookmarks: new Set(readJSON(STORAGE_KEYS.bookmarks, [])),
    settings: { ...DEFAULT_SETTINGS, ...readJSON(STORAGE_KEYS.settings, {}) },
    currentReaderId: null,
  };

  function readJSON(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }

  function writeJSON(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      // Ignore quota errors cleanly
    }
  }

  function escapeHTML(str = "") {
    return String(str)
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#39;");
  }

  function formatHKDate(iso) {
    if (!iso) return "--";
    const dt = new Date(iso);
    if (Number.isNaN(dt.getTime())) return iso;
    return new Intl.DateTimeFormat("zh-HK", {
      timeZone: "Asia/Hong_Kong",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(dt);
  }

  function formatRelativeHK(iso) {
    const dt = new Date(iso);
    if (Number.isNaN(dt.getTime())) return "--";
    const diffMs = Date.now() - dt.getTime();
    const diffMin = Math.floor(diffMs / 60000);
    if (diffMin < 1) return "剛剛";
    if (diffMin < 60) return `${diffMin} 分鐘前`;
    const diffHr = Math.floor(diffMin / 60);
    if (diffHr < 24) return `${diffHr} 小時前`;
    const diffDay = Math.floor(diffHr / 24);
    if (diffDay < 7) return `${diffDay} 日前`;
    return formatHKDate(iso).split(" ")[0];
  }

  function getMonthKey(iso) {
    const dt = new Date(iso);
    if (Number.isNaN(dt.getTime())) return "其他";
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Hong_Kong",
      year: "numeric",
      month: "2-digit",
    }).format(dt);
  }

  function showToast(msg) {
    const el = document.getElementById("toast");
    el.textContent = msg;
    el.classList.add("show");
    clearTimeout(showToast._timer);
    showToast._timer = setTimeout(() => el.classList.remove("show"), 2600);
  }

  function showBanner(text, type = "info") {
    const banner = document.getElementById("status-banner");
    const label = document.getElementById("status-banner-text");
    banner.className = `status-banner ${type}`;
    label.textContent = text;
    banner.hidden = false;
  }

  function hideBanner() {
    document.getElementById("status-banner").hidden = true;
  }

  function getAllMergedArticles() {
    const map = new Map();
    const push = (list) => {
      for (const item of list || []) {
        if (!item || !item.id) continue;
        if (!map.has(item.id) || !item.is_demo) {
          map.set(item.id, item);
        }
      }
    };
    push(state.archiveArticles);
    push(state.activeArticles);
    push(state.liveArticles);
    const all = Array.from(map.values());
    const real = all.filter((item) => !item.is_demo);
    const chosen = real.length > 0 ? real : all;
    return chosen.sort(
      (a, b) => new Date(b.published_at || 0) - new Date(a.published_at || 0)
    );
  }

  function isBareStub(item) {
    const txt = (item.content_yue || item.summary_yue || "").trim();
    return txt.length < 36 || txt.startsWith("黑客新聞討論（") || txt.startsWith("Hacker News discussion");
  }

  function getTodayList() {
    const cutoff = Date.now() - Number(state.settings.archiveDays || 30) * 86400000;
    return getAllMergedArticles()
      .filter((a) => new Date(a.published_at || 0).getTime() >= cutoff)
      .sort((a, b) => {
        const sa = isBareStub(a) ? 1 : 0;
        const sb = isBareStub(b) ? 1 : 0;
        if (sa !== sb) return sa - sb;
        return new Date(b.published_at || 0) - new Date(a.published_at || 0);
      });
  }

  function getOlderList(days = state.settings.archiveDays) {
    const cutoff = Date.now() - Number(days || 30) * 86400000;
    return getAllMergedArticles().filter((a) => new Date(a.published_at || 0).getTime() < cutoff);
  }

  function applyFilters(items) {
    const q = state.search.trim().toLowerCase();
    return items.filter((item) => {
      if (state.category !== "ALL" && item.category !== state.category) return false;
      if (state.langFilter !== "ALL" && (item.source_lang || "").toUpperCase() !== state.langFilter) return false;
      if (q) {
        const hay = [
          item.title_yue,
          item.summary_yue,
          item.title_orig,
          item.summary_orig,
          item.source,
          item.category,
        ]
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  function getDisplayTitle(item) {
    if (state.viewMode === "orig") return item.title_orig || item.title_yue;
    return item.title_yue || item.title_orig;
  }

  function getDisplaySummary(item) {
    if (state.viewMode === "orig") return item.summary_orig || item.summary_yue;
    return item.summary_yue || item.summary_orig;
  }

  function renderMeta(item) {
    const lang = (item.source_lang || "EN").toUpperCase();
    const isUntranslated = item.translation_engine === "untranslated";
    const badgeLabel = isUntranslated ? `${lang} 原文（待翻譯）` : `${lang} → 粵`;
    const demoBadge = item.is_demo ? `<span class="demo-mark">示範資料</span>` : "";
    const detailLen = (item.content_yue || item.summary_yue || "").length;
    const detailBadge = detailLen >= 220 && !isUntranslated ? `<span class="detail-tag">詳細內文</span>` : "";
    return `
      <span class="lang-badge" data-lang="${escapeHTML(lang)}" title="原文語言：${escapeHTML(LANG_LABELS[lang] || lang)}">${escapeHTML(badgeLabel)}</span>
      <span class="cat-label">${escapeHTML(item.category || "科技")}</span>
      ${detailBadge}
      <span>${escapeHTML(item.source || "未知來源")}</span>
      <span aria-hidden="true">·</span>
      <time datetime="${escapeHTML(item.published_at || "")}" title="${escapeHTML(formatHKDate(item.published_at))}">${escapeHTML(formatRelativeHK(item.published_at))}</time>
      ${demoBadge}
    `;
  }

  function renderCard(item) {
    const isSaved = state.bookmarks.has(item.id);
    const origLine =
      state.viewMode === "bilingual" && item.title_orig && item.title_orig !== item.title_yue
        ? `<p class="orig-subtitle">${escapeHTML(item.title_orig)}</p>`
        : "";

    return `
      <article class="article-card" data-id="${escapeHTML(item.id)}">
        <div class="card-meta">${renderMeta(item)}</div>
        <h3 class="card-headline" data-open-id="${escapeHTML(item.id)}">${escapeHTML(getDisplayTitle(item))}</h3>
        ${origLine}
        <p class="card-summary">${escapeHTML(getDisplaySummary(item))}</p>
        <div class="card-footer">
          <div class="footer-actions">
            <button type="button" class="text-action" data-open-id="${escapeHTML(item.id)}">全文重點</button>
            <button type="button" class="text-action ${isSaved ? "bookmarked" : ""}" data-bookmark-id="${escapeHTML(item.id)}">
              ${isSaved ? "★ 已收藏" : "☆ 收藏"}
            </button>
          </div>
          <a class="text-action" href="${escapeHTML(item.url || "#")}" target="_blank" rel="noopener noreferrer">原文 ↗</a>
        </div>
      </article>
    `;
  }

  function renderLeadStory(item) {
    const isSaved = state.bookmarks.has(item.id);
    const takeaways = (item.key_points_yue || []).length
      ? item.key_points_yue
      : [
          `原文來自 ${item.source}（${LANG_LABELS[item.source_lang] || item.source_lang}），已自動轉寫成香港廣東話。`,
          "撳「全文重點」可以即時切換廣東話同原文對照，亦可以一撳複製摘要。",
        ];

    const origLine =
      state.viewMode === "bilingual" && item.title_orig && item.title_orig !== item.title_yue
        ? `<p class="orig-subtitle">${escapeHTML(item.title_orig)}</p>`
        : "";

    return `
      <article class="lead-story">
        <div>
          <div class="lead-meta">${renderMeta(item)}</div>
          <h2 class="lead-headline" data-open-id="${escapeHTML(item.id)}">${escapeHTML(getDisplayTitle(item))}</h2>
          ${origLine}
          <p class="lead-summary">${escapeHTML(getDisplaySummary(item))}</p>
          <div class="footer-actions">
            <button type="button" class="btn btn-primary btn-sm" data-open-id="${escapeHTML(item.id)}">打開廣東話重點</button>
            <button type="button" class="btn btn-secondary btn-sm" data-bookmark-id="${escapeHTML(item.id)}">
              ${isSaved ? "★ 已收藏" : "☆ 收藏"}
            </button>
            <a class="btn btn-ghost btn-sm" href="${escapeHTML(item.url || "#")}" target="_blank" rel="noopener noreferrer">原文 ↗</a>
          </div>
        </div>
        <aside class="lead-aside">
          <div>
            <p class="takeaways-title">焦點速睇</p>
            <ul class="takeaways-list">
              ${takeaways.map((kp) => `<li>${escapeHTML(kp)}</li>`).join("")}
            </ul>
          </div>
          <div class="field-hint">
            引擎：${escapeHTML(item.translation_engine || state.translationEngine)}
          </div>
        </aside>
      </article>
    `;
  }

  function renderFeedView() {
    const viewFeed = document.getElementById("view-feed");
    const viewGdrive = document.getElementById("view-gdrive");
    const filterBar = document.getElementById("filter-bar");

    if (state.tab === "gdrive") {
      filterBar.hidden = true;
      viewFeed.hidden = true;
      viewGdrive.hidden = false;
      renderGDriveView();
      return;
    }

    filterBar.hidden = false;
    viewFeed.hidden = false;
    viewGdrive.hidden = true;

    let baseList = [];
    if (state.tab === "today") {
      baseList = getTodayList();
    } else if (state.tab === "archive") {
      baseList = getAllMergedArticles();
    } else if (state.tab === "saved") {
      baseList = getAllMergedArticles().filter((a) => state.bookmarks.has(a.id));
    }

    const filtered = applyFilters(baseList);

    if (!filtered.length) {
      const emptyTitle = state.tab === "saved" ? "暫時未有收藏新聞" : "搵唔到符合條件嘅新聞";
      const emptyDesc =
        state.tab === "saved"
          ? "喺任何新聞卡片撳「☆ 收藏」，就可以隨時喺呢度翻睇。"
          : "試吓轉另一個分類、清空搜尋關鍵字，或者撳右上角「即時 Refresh」。";
      viewFeed.innerHTML = `
        <div class="empty-state">
          <h3>${escapeHTML(emptyTitle)}</h3>
          <p>${escapeHTML(emptyDesc)}</p>
        </div>
      `;
      return;
    }

    if (state.tab === "today" && !state.search.trim() && state.category === "ALL" && state.langFilter === "ALL") {
      const [lead, ...rest] = filtered;
      viewFeed.innerHTML = `
        ${renderLeadStory(lead)}
        <div class="articles-grid">
          ${rest.map(renderCard).join("")}
        </div>
      `;
      return;
    }

    if (state.tab === "archive") {
      const groups = new Map();
      for (const art of filtered) {
        const key = getMonthKey(art.published_at);
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(art);
      }
      viewFeed.innerHTML = Array.from(groups.entries())
        .map(
          ([month, items]) => `
            <section>
              <h2 class="month-heading">${escapeHTML(month)} <span>${items.length} 篇</span></h2>
              <div class="articles-grid">${items.map(renderCard).join("")}</div>
            </section>
          `
        )
        .join("");
      return;
    }

    viewFeed.innerHTML = `<div class="articles-grid">${filtered.map(renderCard).join("")}</div>`;
  }

  function renderGDriveView() {
    const viewGdrive = document.getElementById("view-gdrive");
    const all = getAllMergedArticles();
    const older = getOlderList(state.settings.archiveDays);
    const active = getTodayList();
    const folderUrl = state.settings.gdriveFolderUrl || (state.gdriveIndex.folder_id ? `https://drive.google.com/drive/folders/${state.gdriveIndex.folder_id}` : "");

    const files = state.gdriveIndex.files || [];
    const rows = files.length
      ? files
          .map(
            (f) => `
            <tr>
              <td><strong>${escapeHTML(f.month)}</strong></td>
              <td>${escapeHTML(String(f.count))} 篇</td>
              <td>
                <span class="sync-tag ${escapeHTML(f.status || "local_only")}">
                  ${f.status === "synced" ? "已同步 Google Drive" : "本機待上傳"}
                </span>
              </td>
              <td>
                <div class="footer-actions">
                  ${f.md_url ? `<a class="text-action" href="${escapeHTML(f.md_url)}" target="_blank" rel="noopener noreferrer">Markdown ↗</a>` : ""}
                  ${f.json_url ? `<a class="text-action" href="${escapeHTML(f.json_url)}" target="_blank" rel="noopener noreferrer">JSON ↗</a>` : ""}
                  <button type="button" class="text-action" data-export-month="${escapeHTML(f.month)}" data-export-fmt="md">下載 MD</button>
                  <button type="button" class="text-action" data-export-month="${escapeHTML(f.month)}" data-export-fmt="json">下載 JSON</button>
                </div>
              </td>
            </tr>
          `
          )
          .join("")
      : `<tr><td colspan="4" style="color:var(--ink-muted)">暫時未有月份歸檔紀錄。</td></tr>`;

    viewGdrive.innerHTML = `
      <div class="archive-grid">
        <div class="panel">
          <h2 class="panel-title">Google Drive 舊聞備份</h2>
          <p class="panel-desc">超過設定天數嘅新聞會自動整理成按月 JSON 同埋香港廣東話 Markdown 檔。你可以用 GitHub Actions 全自動上傳到 Google Drive，或者喺呢度一撳下載再放入 Drive。</p>
          <div class="stat-row">
            <div class="stat-box">
              <div class="stat-num">${all.length}</div>
              <div class="stat-label">總新聞數目</div>
            </div>
            <div class="stat-box">
              <div class="stat-num">${active.length}</div>
              <div class="stat-label">活躍新聞（近 ${escapeHTML(String(state.settings.archiveDays))} 日）</div>
            </div>
            <div class="stat-box">
              <div class="stat-num">${older.length}</div>
              <div class="stat-label">可歸檔舊聞</div>
            </div>
          </div>
          <div class="export-controls">
            <label for="export-scope" class="sr-only">匯出範圍</label>
            <select id="export-scope" class="select-input">
              <option value="older">只匯出超過 ${escapeHTML(String(state.settings.archiveDays))} 日舊聞 (${older.length})</option>
              <option value="all">匯出全部新聞 (${all.length})</option>
              <option value="saved">只匯出已收藏 (${state.bookmarks.size})</option>
            </select>
            <button type="button" class="btn btn-primary btn-sm" id="btn-export-md">匯出 Markdown (.md)</button>
            <button type="button" class="btn btn-secondary btn-sm" id="btn-export-json">匯出 JSON</button>
            <button type="button" class="btn btn-secondary btn-sm" id="btn-export-csv">匯出 CSV</button>
          </div>
        </div>

        <div class="panel">
          <h2 class="panel-title">自動化流程</h2>
          <p class="panel-desc">Repo 已經內建 <code>archive-to-gdrive.yml</code>，每月 1 號自動把 <code>data/archive/YYYY-MM.json</code> 轉埋 Markdown 上傳至你嘅 Google Drive 資料夾。</p>
          <ul class="takeaways-list" style="margin-bottom:16px">
            <li>喺 GitHub Secrets 填入 <code>GDRIVE_FOLDER_ID</code> 同 OAuth / Service Account 憑證</li>
            <li>每次上傳會自動更新 <code>data/gdrive-index.json</code>，網站即顯示直達連結</li>
            <li>想慳 repo 位，可將 <code>PRUNE_ARCHIVED_LOCAL</code> 設為 <code>true</code></li>
          </ul>
          ${
            folderUrl
              ? `<a href="${escapeHTML(folderUrl)}" target="_blank" rel="noopener noreferrer" class="btn btn-secondary btn-sm">打開 Google Drive 資料夾 ↗</a>`
              : `<button type="button" class="btn btn-secondary btn-sm" id="btn-open-settings-from-drive">喺設定加入 Google Drive 連結</button>`
          }
        </div>
      </div>

      <div class="panel">
        <h2 class="panel-title">月份歸檔索引</h2>
        <p class="panel-desc">最近索引更新：${escapeHTML(formatHKDate(state.gdriveIndex.updated_at))}</p>
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>月份</th>
                <th>文章數</th>
                <th>狀態</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>${rows}</tbody>
          </table>
        </div>
      </div>
    `;

    viewGdrive.querySelector("#btn-export-md")?.addEventListener("click", () => handleBulkExport("md"));
    viewGdrive.querySelector("#btn-export-json")?.addEventListener("click", () => handleBulkExport("json"));
    viewGdrive.querySelector("#btn-export-csv")?.addEventListener("click", () => handleBulkExport("csv"));
    viewGdrive.querySelector("#btn-open-settings-from-drive")?.addEventListener("click", openSettings);
    viewGdrive.querySelectorAll("[data-export-month]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const month = btn.dataset.exportMonth;
        const fmt = btn.dataset.exportFmt;
        const items = getAllMergedArticles().filter((a) => getMonthKey(a.published_at) === month);
        downloadArticles(items, `AI-IT-Cantonese-News-${month}`, fmt);
      });
    });
  }

  function articlesToMarkdown(items, label) {
    const lines = [
      `# AI・IT 廣東話日報 — ${label}`,
      "",
      `- 匯出時間：${formatHKDate(new Date().toISOString())} HKT`,
      `- 新聞數目：${items.length} 篇`,
      "",
      "---",
      "",
    ];
    for (const a of items) {
      lines.push(`## ${a.title_yue || a.title_orig}`);
      lines.push(`- **來源**：${a.source}（原文：${a.source_lang}）｜**分類**：${a.category}｜**日期**：${formatHKDate(a.published_at)}`);
      if (a.title_orig && a.title_orig !== a.title_yue) {
        lines.push(`- **原文標題**：${a.title_orig}`);
      }
      if (a.url) lines.push(`- **連結**：${a.url}`);
      lines.push("", a.content_yue || a.summary_yue || a.summary_orig || "");
      if ((a.key_points_yue || []).length) {
        lines.push("", "**重點速睇：**");
        for (const kp of a.key_points_yue) lines.push(`- ${kp}`);
      }
      lines.push("", "---", "");
    }
    return lines.join("\n");
  }

  function articlesToCSV(items) {
    const cols = ["published_at", "source_lang", "category", "source", "title_yue", "summary_yue", "title_orig", "url"];
    const cell = (v) => `"${String(v ?? "").replaceAll('"', '""')}"`;
    return [cols.join(","), ...items.map((a) => cols.map((c) => cell(a[c])).join(","))].join("\n");
  }

  function triggerDownload(filename, content, mime) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  function downloadArticles(items, baseName, fmt) {
    if (!items.length) {
      showToast("呢個範圍暫時冇新聞可以匯出。");
      return;
    }
    if (fmt === "json") {
      triggerDownload(`${baseName}.json`, JSON.stringify(items, null, 2), "application/json;charset=utf-8");
    } else if (fmt === "csv") {
      triggerDownload(`${baseName}.csv`, "\uFEFF" + articlesToCSV(items), "text/csv;charset=utf-8");
    } else {
      triggerDownload(`${baseName}.md`, articlesToMarkdown(items, baseName), "text/markdown;charset=utf-8");
    }
    showToast(`已下載 ${baseName}.${fmt}，可以直接放入 Google Drive！`);
  }

  function handleBulkExport(fmt) {
    const scope = document.getElementById("export-scope")?.value || "older";
    let items = [];
    let label = "archive";
    if (scope === "older") {
      items = getOlderList(state.settings.archiveDays);
      label = `older-than-${state.settings.archiveDays}d`;
    } else if (scope === "saved") {
      items = getAllMergedArticles().filter((a) => state.bookmarks.has(a.id));
      label = "saved-bookmarks";
    } else {
      items = getAllMergedArticles();
      label = "all-news";
    }
    downloadArticles(items, `AI-IT-Cantonese-News-${label}`, fmt);
  }

  function updateHeaderStats() {
    document.getElementById("count-today").textContent = String(getTodayList().length);
    document.getElementById("count-archive").textContent = String(getAllMergedArticles().length);
    document.getElementById("count-saved").textContent = String(
      getAllMergedArticles().filter((a) => state.bookmarks.has(a.id)).length
    );
    document.getElementById("engine-badge").textContent = `翻譯引擎：${state.translationEngine}`;
    document.getElementById("last-updated-text").textContent = `上次更新：${formatHKDate(state.updatedAt)} HKT`;
  }

  function openReader(id) {
    const item = getAllMergedArticles().find((a) => a.id === id);
    if (!item) return;
    state.currentReaderId = id;

    document.getElementById("reader-meta").innerHTML = renderMeta(item);
    document.getElementById("reader-title").textContent = item.title_yue || item.title_orig;

    const fullYue = (item.content_yue || item.summary_yue || item.summary_orig || "").trim();
    const yueParas = fullYue.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
    document.getElementById("reader-summary").innerHTML = yueParas.length
      ? yueParas.map((p) => `<p>${escapeHTML(p)}</p>`).join("")
      : `<p>${escapeHTML(fullYue)}</p>`;

    const kps = item.key_points_yue || [];
    const kpWrap = document.getElementById("reader-takeaways-wrap");
    if (kps.length) {
      kpWrap.hidden = false;
      document.getElementById("reader-takeaways").innerHTML = kps.map((k) => `<li>${escapeHTML(k)}</li>`).join("");
    } else {
      kpWrap.hidden = true;
    }

    document.getElementById("reader-orig-lang").textContent = item.source_lang || "EN";
    document.getElementById("reader-orig-title").textContent = item.title_orig || "";
    const fullOrig = (item.content_orig || item.summary_orig || "").trim();
    const origParas = fullOrig.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
    document.getElementById("reader-orig-summary").innerHTML = origParas.length
      ? origParas.map((p) => `<p>${escapeHTML(p)}</p>`).join("")
      : `<p>${escapeHTML(fullOrig)}</p>`;
    document.getElementById("reader-source-link").href = item.url || "#";

    const bmBtn = document.getElementById("reader-bookmark-btn");
    bmBtn.textContent = state.bookmarks.has(id) ? "★ 已收藏" : "☆ 收藏";

    const backdrop = document.getElementById("article-backdrop");
    backdrop.classList.add("open");
    backdrop.setAttribute("aria-hidden", "false");
  }

  function closeReader() {
    const backdrop = document.getElementById("article-backdrop");
    backdrop.classList.remove("open");
    backdrop.setAttribute("aria-hidden", "true");
    state.currentReaderId = null;
  }

  function toggleBookmark(id) {
    if (state.bookmarks.has(id)) {
      state.bookmarks.delete(id);
      showToast("已取消收藏");
    } else {
      state.bookmarks.add(id);
      showToast("已加入收藏");
    }
    writeJSON(STORAGE_KEYS.bookmarks, Array.from(state.bookmarks));
    updateHeaderStats();
    renderFeedView();
    if (state.currentReaderId === id) {
      document.getElementById("reader-bookmark-btn").textContent = state.bookmarks.has(id) ? "★ 已收藏" : "☆ 收藏";
    }
  }

  function openSettings() {
    document.getElementById("setting-gemini-key").value = state.settings.geminiKey || "";
    document.getElementById("setting-gh-repo").value = state.settings.ghRepo || "";
    document.getElementById("setting-gh-branch").value = state.settings.ghBranch || "main";
    document.getElementById("setting-gh-token").value = state.settings.ghToken || "";
    document.getElementById("setting-archive-days").value = String(state.settings.archiveDays || 30);
    document.getElementById("setting-gdrive-folder").value = state.settings.gdriveFolderUrl || "";
    document.getElementById("setting-custom-rss").value = state.settings.customRss || "";

    const backdrop = document.getElementById("settings-backdrop");
    backdrop.classList.add("open");
    backdrop.setAttribute("aria-hidden", "false");
  }

  function closeSettings() {
    const backdrop = document.getElementById("settings-backdrop");
    backdrop.classList.remove("open");
    backdrop.setAttribute("aria-hidden", "true");
  }

  function saveSettings() {
    state.settings = {
      geminiKey: document.getElementById("setting-gemini-key").value.trim(),
      ghRepo: document.getElementById("setting-gh-repo").value.trim(),
      ghBranch: document.getElementById("setting-gh-branch").value.trim() || "main",
      ghToken: document.getElementById("setting-gh-token").value.trim(),
      archiveDays: Number(document.getElementById("setting-archive-days").value || 30),
      gdriveFolderUrl: document.getElementById("setting-gdrive-folder").value.trim(),
      customRss: document.getElementById("setting-custom-rss").value.trim(),
    };
    writeJSON(STORAGE_KEYS.settings, state.settings);
    closeSettings();
    updateHeaderStats();
    renderFeedView();
    showToast("設定已儲存到本機瀏覽器");
  }

  // Translation helpers for browser-side live Refresh
  async function translateWithGemini(items, apiKey) {
    const payload = items.map((a) => ({
      id: a.id,
      lang: a.source_lang,
      title: a.title_orig,
      summary: a.summary_orig,
    }));
    const resp = await fetch(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
        body: JSON.stringify({
          system_instruction: {
            parts: [
              {
                text: "你係香港科技新聞編輯，將任何語言嘅 AI/IT 新聞改寫成地道香港廣東話（用 嘅、係、冇、咗、啲、佢，保留英文科技術語如 AI、LLM、GPU、API）。只輸出純 JSON Array，每個 object 包含：id, source_lang, category（只限 AI 模型 / 開發工具 / 硬件晶片 / 網絡安全 / 商業動態 / 開源）, title_yue, summary_yue, key_points_yue（2 點字串陣列）。",
              },
            ],
          },
          contents: [{ parts: [{ text: JSON.stringify(payload) }] }],
          generationConfig: { temperature: 0.3, responseMimeType: "application/json" },
        }),
      }
    );
    if (!resp.ok) throw new Error(`Gemini HTTP ${resp.status}`);
    const data = await resp.json();
    const raw = data?.candidates?.[0]?.content?.parts?.[0]?.text || "[]";
    const cleaned = raw.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim();
    const rows = JSON.parse(cleaned);
    const map = new Map(rows.map((r) => [r.id, r]));
    return items.map((a) => {
      const t = map.get(a.id);
      if (!t) return a;
      return {
        ...a,
        source_lang: (t.source_lang || a.source_lang || "EN").toUpperCase(),
        category: t.category || a.category,
        title_yue: t.title_yue || a.title_orig,
        summary_yue: t.summary_yue || a.summary_orig,
        key_points_yue: Array.isArray(t.key_points_yue) ? t.key_points_yue.slice(0, 3) : [],
        translation_engine: "gemini-2.5-flash (browser)",
      };
    });
  }

  async function translateWithGoogleYue(text) {
    if (!text) return "";
    const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=yue&dt=t&q=${encodeURIComponent(text)}`;
    const resp = await fetch(url);
    if (!resp.ok) throw new Error("Translate failed");
    const data = await resp.json();
    return (data[0] || []).map((seg) => seg[0] || "").join("").trim();
  }

  async function translateWithMyMemoryYue(text, sourceLang = "EN") {
    if (!text) return "";
    const map = { EN: "en", JA: "ja", KO: "ko", ZH: "zh-TW", FR: "fr", DE: "de", ES: "es" };
    const src = map[(sourceLang || "EN").toUpperCase()] || "en";
    const clipped = text.length > 260 ? text.slice(0, 260) : text;
    const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(clipped)}&langpair=${src}|yue`;
    const resp = await fetch(url);
    if (!resp.ok) throw new Error("MyMemory failed");
    const data = await resp.json();
    const out = data?.responseData?.translatedText || "";
    if (!out || /MYMEMORY WARNING/i.test(out)) throw new Error("MyMemory quota warning");
    return out.trim();
  }

  async function fetchLiveNews() {
    const btn = document.getElementById("refresh-live-btn");
    const icon = document.getElementById("refresh-icon");
    btn.disabled = true;
    icon.classList.add("spin");
    showBanner("正在抓取最新全球 AI / IT 新聞並轉譯成廣東話…");

    try {
      const fetched = [];

      // 1. Hacker News Algolia API (fresh AI + front page stories, CORS friendly)
      const hnEndpoints = [
        {
          url: "https://hn.algolia.com/api/v1/search_by_date?query=AI&tags=story&hitsPerPage=6",
          source: "Hacker News (AI)",
          category: "AI 模型",
        },
        {
          url: "https://hn.algolia.com/api/v1/search?tags=front_page&hitsPerPage=4",
          source: "Hacker News 頭條",
          category: "開發工具",
        },
      ];

      for (const ep of hnEndpoints) {
        try {
          const hnResp = await fetch(ep.url);
          if (!hnResp.ok) continue;
          const hnData = await hnResp.json();
          for (const hit of hnData.hits || []) {
            if (!hit.title) continue;
            const url = hit.url || `https://news.ycombinator.com/item?id=${hit.objectID}`;
            fetched.push({
              id: `hn-${hit.objectID}`,
              url,
              source: ep.source,
              source_lang: "EN",
              category: ep.category,
              published_at: hit.created_at || new Date().toISOString(),
              title_orig: hit.title,
              summary_orig: `Hacker News discussion (${hit.points || 0} points, ${hit.num_comments || 0} comments).`,
              title_yue: hit.title,
              summary_yue: `Hacker News 熱門討論（${hit.points || 0} 分，${hit.num_comments || 0} 條留言）。`,
              key_points_yue: [],
              is_demo: false,
            });
          }
        } catch {
          // Continue with remaining sources
        }
      }

      // 2. Multilingual RSS feeds via rss2json (defaults when customRss is empty)
      const defaultRss = [
        { url: "https://techcrunch.com/category/artificial-intelligence/feed/", name: "TechCrunch AI", lang: "EN", category: "AI 模型" },
        { url: "https://rss.itmedia.co.jp/rss/2.0/aiplus.xml", name: "ITmedia AI+", lang: "JA", category: "AI 模型" },
        { url: "https://www.ithome.com.tw/rss", name: "iThome", lang: "ZH", category: "開源" },
        { url: "https://news.hada.io/rss/news", name: "GeekNews Korea", lang: "KO", category: "開發工具" },
      ];

      const customLines = (state.settings.customRss || "")
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 4)
        .map((url) => ({ url, name: "", lang: "", category: "AI 模型" }));

      const rssTargets = customLines.length ? customLines : defaultRss;

      for (const feedCfg of rssTargets) {
        try {
          const r = await fetch(`https://api.rss2json.com/v1/api.json?rss_url=${encodeURIComponent(feedCfg.url)}`);
          if (!r.ok) continue;
          const data = await r.json();
          if (data.status && data.status !== "ok") continue;
          const feedTitle = feedCfg.name || data.feed?.title || "自訂 RSS";
          for (const entry of (data.items || []).slice(0, 3)) {
            const plain = String(entry.description || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 260);
            const rawKey = entry.link || entry.title || "";
            let hash = 2166136261;
            for (let i = 0; i < rawKey.length; i += 1) {
              hash ^= rawKey.charCodeAt(i);
              hash = Math.imul(hash, 16777619);
            }
            const detectedLang = feedCfg.lang || (/[\u3040-\u30ff]/.test(entry.title || "") ? "JA" : /[\uac00-\ud7af]/.test(entry.title || "") ? "KO" : /[\u4e00-\u9fff]/.test(entry.title || "") ? "ZH" : "EN");
            fetched.push({
              id: `rss-${(hash >>> 0).toString(16)}`,
              url: entry.link || feedCfg.url,
              source: feedTitle,
              source_lang: detectedLang,
              category: feedCfg.category || "AI 模型",
              published_at: entry.pubDate ? new Date(entry.pubDate.replace(" ", "T") + (entry.pubDate.includes("Z") || entry.pubDate.includes("+") ? "" : "Z")).toISOString() : new Date().toISOString(),
              title_orig: entry.title || "",
              summary_orig: plain || entry.title || "",
              title_yue: entry.title || "",
              summary_yue: plain || entry.title || "",
              key_points_yue: [],
              is_demo: false,
            });
          }
        } catch {
          // Skip broken feed
        }
      }

      if (!fetched.length) {
        throw new Error("暫時無法連接外部新聞 API，請稍後再試或改用 GitHub Actions。");
      }

      // Deduplicate fetched batch
      const uniq = new Map();
      for (const item of fetched) {
        if (!uniq.has(item.id)) uniq.set(item.id, item);
      }
      const deduped = Array.from(uniq.values());

      let translated = deduped;
      let engine = "google-yue (browser)";

      const translateFallbackAll = async (list, label) =>
        Promise.all(
          list.map(async (item) => {
            const isShortHn = item.summary_orig.startsWith("Hacker News discussion");
            try {
              const titleYue = await translateWithGoogleYue(item.title_orig);
              const summaryYue = isShortHn
                ? item.summary_yue
                : await translateWithGoogleYue(item.summary_orig).catch(() => item.summary_orig);
              return {
                ...item,
                title_yue: titleYue || item.title_orig,
                summary_yue: summaryYue || item.summary_orig,
                translation_engine: label,
              };
            } catch {
              try {
                const titleYue = await translateWithMyMemoryYue(item.title_orig, item.source_lang);
                const summaryYue = isShortHn
                  ? item.summary_yue
                  : await translateWithMyMemoryYue(item.summary_orig, item.source_lang).catch(() => item.summary_orig);
                return {
                  ...item,
                  title_yue: titleYue || item.title_orig,
                  summary_yue: summaryYue || item.summary_orig,
                  translation_engine: "mymemory-yue (browser)",
                };
              } catch {
                return { ...item, translation_engine: "untranslated" };
              }
            }
          })
        );

      if (state.settings.geminiKey) {
        try {
          translated = await translateWithGemini(deduped, state.settings.geminiKey);
          engine = "gemini-2.5-flash (browser)";
        } catch {
          translated = await translateFallbackAll(deduped, "google-yue (fallback)");
          engine = "google-yue (fallback)";
        }
      } else {
        translated = await translateFallbackAll(deduped, "google-yue (browser)");
      }

      const existingIds = new Set(state.liveArticles.map((a) => a.id));
      state.liveArticles = [...translated.filter((a) => !existingIds.has(a.id)), ...state.liveArticles].slice(0, 80);
      writeJSON(STORAGE_KEYS.liveCache, state.liveArticles);
      state.updatedAt = new Date().toISOString();
      state.translationEngine = engine;
      updateHeaderStats();
      renderFeedView();
      showBanner(`已即時抓取並更新 ${translated.length} 條最新多語言 AI / IT 新聞（翻譯引擎：${engine}）。`, "success");
    } catch (err) {
      showBanner(`即時 Refresh 失敗：${err.message || err}`, "warning");
    } finally {
      btn.disabled = false;
      icon.classList.remove("spin");
    }
  }

  async function triggerGitHubActions() {
    if (!state.settings.ghRepo || !state.settings.ghToken) {
      openSettings();
      showBanner("請先喺「設定」填入 GitHub Repo（例如 username/cantonese-tech-news）同 Fine-grained PAT。", "warning");
      return;
    }

    const btn = document.getElementById("trigger-actions-btn");
    btn.disabled = true;
    try {
      const resp = await fetch(
        `https://api.github.com/repos/${state.settings.ghRepo}/actions/workflows/fetch-news.yml/dispatches`,
        {
          method: "POST",
          headers: {
            Accept: "application/vnd.github+json",
            Authorization: `Bearer ${state.settings.ghToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ ref: state.settings.ghBranch || "main" }),
        }
      );
      if (resp.status === 204) {
        showBanner("已成功觸發 GitHub Actions 抓取及翻譯最新新聞！約 1–2 分鐘後重新整理頁面就會見到更新。", "success");
      } else {
        throw new Error(`GitHub API HTTP ${resp.status}`);
      }
    } catch (err) {
      showBanner(`觸發失敗：${err.message}（請確認 Repo 名稱及 Token 嘅 Actions write 權限）。`, "error");
    } finally {
      btn.disabled = false;
    }
  }

  function applyTheme(theme) {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem(STORAGE_KEYS.theme, theme);
    document.getElementById("theme-toggle-btn").textContent = theme === "dark" ? "淺色" : "深色";
  }

  async function loadStaticData() {
    try {
      const newsResp = await fetch("./data/news.json", { cache: "no-store" });
      if (newsResp.ok) {
        const data = await newsResp.json();
        state.activeArticles = data.articles || [];
        state.updatedAt = data.updated_at || "";
        state.translationEngine = data.translation_engine || "gemini-ready";
        state.availableMonths = data.available_months || [];
        if (data.archive_after_days && !readJSON(STORAGE_KEYS.settings, null)) {
          state.settings.archiveDays = data.archive_after_days;
        }
      }
    } catch {
      showBanner("未能載入 ./data/news.json，請確認係經 HTTP server 或 GitHub Pages 開啟。", "warning");
    }

    // Load local monthly archives
    const archiveLoaded = [];
    for (const entry of state.availableMonths) {
      try {
        const r = await fetch(`./${entry.file}`, { cache: "no-store" });
        if (r.ok) {
          const m = await r.json();
          archiveLoaded.push(...(m.articles || []));
        }
      } catch {
        // Ignore missing month
      }
    }
    state.archiveArticles = archiveLoaded;

    try {
      const gResp = await fetch("./data/gdrive-index.json", { cache: "no-store" });
      if (gResp.ok) {
        state.gdriveIndex = await gResp.json();
      }
    } catch {
      // Optional file
    }

    updateHeaderStats();
    renderFeedView();
  }

  function bindEvents() {
    // Hong Kong live date label
    document.getElementById("hk-date-display").textContent = new Intl.DateTimeFormat("zh-HK", {
      timeZone: "Asia/Hong_Kong",
      year: "numeric",
      month: "long",
      day: "numeric",
      weekday: "long",
    }).format(new Date());

    // Theme
    const savedTheme = localStorage.getItem(STORAGE_KEYS.theme) || (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
    applyTheme(savedTheme);
    document.getElementById("theme-toggle-btn").addEventListener("click", () => {
      applyTheme(document.documentElement.dataset.theme === "dark" ? "light" : "dark");
    });

    // Language display toggle
    document.querySelectorAll("[data-view-mode]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.viewMode === state.viewMode);
      btn.addEventListener("click", () => {
        state.viewMode = btn.dataset.viewMode;
        localStorage.setItem(STORAGE_KEYS.viewMode, state.viewMode);
        document.querySelectorAll("[data-view-mode]").forEach((b) => b.classList.toggle("active", b === btn));
        renderFeedView();
      });
    });

    // Navigation tabs
    document.querySelectorAll(".tab-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.tab = btn.dataset.tab;
        document.querySelectorAll(".tab-btn").forEach((b) => {
          const active = b === btn;
          b.classList.toggle("active", active);
          b.setAttribute("aria-selected", String(active));
        });
        renderFeedView();
      });
    });

    // Category chips
    document.querySelectorAll("#category-chips .chip").forEach((chip) => {
      chip.addEventListener("click", () => {
        state.category = chip.dataset.category;
        document.querySelectorAll("#category-chips .chip").forEach((c) => c.classList.toggle("active", c === chip));
        renderFeedView();
      });
    });

    // Language filter & search
    document.getElementById("lang-filter").addEventListener("change", (e) => {
      state.langFilter = e.target.value;
      renderFeedView();
    });
    document.getElementById("search-input").addEventListener("input", (e) => {
      state.search = e.target.value;
      renderFeedView();
    });

    // Delegated card actions
    document.getElementById("view-feed").addEventListener("click", (e) => {
      const openBtn = e.target.closest("[data-open-id]");
      if (openBtn) {
        openReader(openBtn.dataset.openId);
        return;
      }
      const bmBtn = e.target.closest("[data-bookmark-id]");
      if (bmBtn) {
        toggleBookmark(bmBtn.dataset.bookmarkId);
      }
    });

    // Reader drawer
    document.getElementById("reader-close-btn").addEventListener("click", closeReader);
    document.getElementById("article-backdrop").addEventListener("click", (e) => {
      if (e.target.id === "article-backdrop") closeReader();
    });
    document.getElementById("reader-bookmark-btn").addEventListener("click", () => {
      if (state.currentReaderId) toggleBookmark(state.currentReaderId);
    });
    document.getElementById("reader-copy-btn").addEventListener("click", async () => {
      const item = getAllMergedArticles().find((a) => a.id === state.currentReaderId);
      if (!item) return;
      const text = `${item.title_yue}\n${item.summary_yue}\n來源：${item.source} (${item.url})`;
      try {
        await navigator.clipboard.writeText(text);
        showToast("已複製廣東話摘要");
      } catch {
        showToast("未能自動複製，請手動選取文字");
      }
    });

    // Settings drawer
    document.getElementById("settings-open-btn").addEventListener("click", openSettings);
    document.getElementById("settings-close-btn").addEventListener("click", closeSettings);
    document.getElementById("settings-save-btn").addEventListener("click", saveSettings);
    document.getElementById("settings-backdrop").addEventListener("click", (e) => {
      if (e.target.id === "settings-backdrop") closeSettings();
    });
    document.getElementById("clear-cache-btn").addEventListener("click", () => {
      state.liveArticles = [];
      localStorage.removeItem(STORAGE_KEYS.liveCache);
      updateHeaderStats();
      renderFeedView();
      showToast("已清除本機即時快取");
    });

    // Refresh & GitHub Actions buttons
    document.getElementById("refresh-live-btn").addEventListener("click", fetchLiveNews);
    document.getElementById("trigger-actions-btn").addEventListener("click", triggerGitHubActions);
    document.getElementById("status-banner-close").addEventListener("click", hideBanner);

    // Escape closes drawers
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        closeReader();
        closeSettings();
      }
    });
  }

  bindEvents();
  loadStaticData();
})();
