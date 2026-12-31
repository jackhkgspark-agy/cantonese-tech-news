#!/usr/bin/env node
/**
 * Zero-API-cost "manual-agent-batch" translation workflow helpers.
 *
 * Commands:
 *   node scripts/manual_translations.mjs export [--limit N] [--only-untranslated] [--out path]
 *   node scripts/manual_translations.mjs merge [inputPath] [--dry-run]
 *   node scripts/manual_translations.mjs status
 *
 * No external dependencies required (Node.js 18+).
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const DATA_DIR = path.join(ROOT, "data");
const NEWS_PATH = path.join(DATA_DIR, "news.json");
const CACHE_PATH = path.join(DATA_DIR, "translations-cache.json");
const PENDING_PATH = path.join(DATA_DIR, "pending-translations.json");

const ALLOWED_CATEGORIES = [
  "AI 模型",
  "開發工具",
  "硬件晶片",
  "網絡安全",
  "商業動態",
  "開源",
];
const CATEGORY_SET = new Set(ALLOWED_CATEGORIES);
const ENGINE_NAME = "manual-agent-batch";
const MAX_CONTENT_ORIG_CHARS = 1200;

function readJson(filePath, fallback) {
  if (!fs.existsSync(filePath)) return fallback;
  const raw = fs.readFileSync(filePath, "utf8");
  return JSON.parse(raw);
}

function writeJsonAtomic(filePath, payload) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp`;
  fs.writeFileSync(tmpPath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  fs.renameSync(tmpPath, filePath);
}

function loadCache() {
  const raw = readJson(CACHE_PATH, null);
  if (!raw || typeof raw !== "object") {
    return { version: 1, updatedAt: null, count: 0, entries: {} };
  }
  const entries =
    raw.entries && typeof raw.entries === "object" && !Array.isArray(raw.entries)
      ? { ...raw.entries }
      : {};
  return {
    version: 1,
    updatedAt: raw.updatedAt ?? null,
    count: Object.keys(entries).length,
    entries,
  };
}

function loadNews() {
  const data = readJson(NEWS_PATH, null);
  if (!data || !Array.isArray(data.articles)) {
    throw new Error(`Invalid or missing ${path.relative(ROOT, NEWS_PATH)} (expected object with articles array).`);
  }
  return data;
}

function parseFlags(args) {
  const positional = [];
  const flags = {
    limit: null,
    onlyUntranslated: false,
    dryRun: false,
    out: null,
  };

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--only-untranslated") {
      flags.onlyUntranslated = true;
    } else if (arg === "--dry-run") {
      flags.dryRun = true;
    } else if (arg === "--limit" && i + 1 < args.length) {
      const n = Number.parseInt(args[++i], 10);
      if (!Number.isFinite(n) || n <= 0) {
        throw new Error("--limit must be a positive integer.");
      }
      flags.limit = n;
    } else if (arg.startsWith("--limit=")) {
      const n = Number.parseInt(arg.slice("--limit=".length), 10);
      if (!Number.isFinite(n) || n <= 0) {
        throw new Error("--limit must be a positive integer.");
      }
      flags.limit = n;
    } else if (arg === "--out" && i + 1 < args.length) {
      flags.out = path.resolve(ROOT, args[++i]);
    } else if (arg.startsWith("--out=")) {
      flags.out = path.resolve(ROOT, arg.slice("--out=".length));
    } else if (arg.startsWith("--")) {
      throw new Error(`Unknown flag: ${arg}`);
    } else {
      positional.push(arg);
    }
  }

  return { positional, flags };
}

function getMissingArticles(articles, cacheEntries, onlyUntranslated = false) {
  const missing = articles.filter((art) => {
    if (!art || !art.id || art.is_demo) return false;
    if (Object.prototype.hasOwnProperty.call(cacheEntries, art.id)) return false;
    if (onlyUntranslated && art.translation_engine !== "untranslated") return false;
    return true;
  });

  // Prioritize genuinely untranslated articles first, then newest published_at
  missing.sort((a, b) => {
    const aUntr = a.translation_engine === "untranslated" ? 0 : 1;
    const bUntr = b.translation_engine === "untranslated" ? 0 : 1;
    if (aUntr !== bUntr) return aUntr - bUntr;
    return String(b.published_at || "").localeCompare(String(a.published_at || ""));
  });

  return missing;
}

function toCompactPendingItem(art) {
  const titleOrig = String(art.title_orig || "").trim();
  const summaryOrig = String(art.summary_orig || "").trim();
  const rawContent = String(art.content_orig || "").trim();

  const item = {
    id: art.id,
    sourceLang: String(art.source_lang || "EN").toUpperCase(),
    source: String(art.source || "").trim(),
    category: CATEGORY_SET.has(art.category) ? art.category : ALLOWED_CATEGORIES[0],
    publishedAt: art.published_at || "",
    currentEngine: art.translation_engine || "untranslated",
    titleOrig,
    summaryOrig,
  };

  if (rawContent && rawContent !== summaryOrig && rawContent.length > summaryOrig.length + 20) {
    item.contentOrig =
      rawContent.length > MAX_CONTENT_ORIG_CHARS
        ? `${rawContent.slice(0, MAX_CONTENT_ORIG_CHARS - 1).trimEnd()}…`
        : rawContent;
  }

  item.titleYue = "";
  item.summaryYue = "";
  return item;
}

function cmdExport(flags) {
  const news = loadNews();
  const cache = loadCache();
  const outPath = flags.out || PENDING_PATH;

  const missingAll = getMissingArticles(news.articles, cache.entries, flags.onlyUntranslated);
  const selected = flags.limit ? missingAll.slice(0, flags.limit) : missingAll;
  const untranslatedCount = missingAll.filter((a) => a.translation_engine === "untranslated").length;

  const payload = {
    version: 1,
    mode: ENGINE_NAME,
    generatedAt: new Date().toISOString(),
    filter: flags.onlyUntranslated ? "only-untranslated" : "all-missing-from-cache",
    totalMissingFromCache: missingAll.length,
    untranslatedInMissing: untranslatedCount,
    exportedCount: selected.length,
    allowedCategories: ALLOWED_CATEGORIES,
    instructions:
      "Translate each item into natural Hong Kong Cantonese (廣東話口語 + 保留 AI/LLM/GPU/API 等英文術語). " +
      "Required fields: titleYue, summaryYue, category (must be in allowedCategories). " +
      "Optional fields: contentYue, keyPointsYue (array of 2-4 short strings). " +
      "Then run: npm run merge-translations",
    items: selected.map(toCompactPendingItem),
  };

  writeJsonAtomic(outPath, payload);

  console.log(
    `[OK] Exported ${selected.length} article(s) to ${path.relative(ROOT, outPath)} ` +
      `(${missingAll.length} missing from cache, ${untranslatedCount} currently untranslated, ${cache.count} already cached).`
  );
  if (flags.limit && missingAll.length > selected.length) {
    console.log(
      `[INFO] ${missingAll.length - selected.length} more pending article(s) remain. ` +
        `Run again after merging to grab the next batch.`
    );
  }
}

function normalizeIncomingRecords(raw) {
  if (Array.isArray(raw)) return raw;
  if (!raw || typeof raw !== "object") {
    throw new Error("Incoming JSON must be an object or array.");
  }
  if (Array.isArray(raw.items)) return raw.items;
  if (Array.isArray(raw.translations)) return raw.translations;

  // Support ID-keyed object: { "<id>": { titleYue, summaryYue, category, ... } }
  return Object.entries(raw).map(([id, value]) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return { id, __invalidShape: true };
    }
    return { id, ...value };
  });
}

function extractString(obj, primary, fallback) {
  if (obj[primary] !== undefined) return obj[primary];
  if (fallback && obj[fallback] !== undefined) return obj[fallback];
  return undefined;
}

function validateAndNormalizeEntry(rec, articleById, cacheEntries, seenIds) {
  if (!rec || typeof rec !== "object" || Array.isArray(rec) || rec.__invalidShape) {
    return { error: "entry must be a JSON object" };
  }

  const id = typeof rec.id === "string" ? rec.id.trim() : "";
  if (!id) {
    return { error: "missing or invalid string id" };
  }

  const rawTitle = extractString(rec, "titleYue", "title_yue");
  const rawSummary = extractString(rec, "summaryYue", "summary_yue");
  const rawContent = extractString(rec, "contentYue", "content_yue");
  const rawKeyPoints = extractString(rec, "keyPointsYue", "key_points_yue");
  const rawCategory = rec.category;
  const rawSourceLang = extractString(rec, "sourceLang", "source_lang");

  const hasTitle = typeof rawTitle === "string" && rawTitle.trim().length > 0;
  const hasSummary = typeof rawSummary === "string" && rawSummary.trim().length > 0;
  const hasContent = typeof rawContent === "string" && rawContent.trim().length > 0;
  const hasKeyPoints = Array.isArray(rawKeyPoints) && rawKeyPoints.some((x) => String(x || "").trim().length > 0);

  // Skip untouched placeholders from partial edits of pending-translations.json
  if (!hasTitle && !hasSummary && !hasContent && !hasKeyPoints) {
    return { skip: true, id };
  }

  const errs = [];
  if (seenIds.has(id)) {
    errs.push("duplicate id in incoming batch");
  }
  seenIds.add(id);

  if (!articleById.has(id) && !Object.prototype.hasOwnProperty.call(cacheEntries, id)) {
    errs.push("id not found in data/news.json");
  }

  if (typeof rawTitle !== "string" || !rawTitle.trim()) {
    errs.push("titleYue must be a non-empty string");
  } else if (rawTitle.trim().length > 300) {
    errs.push("titleYue exceeds 300 characters");
  }

  if (typeof rawSummary !== "string" || !rawSummary.trim()) {
    errs.push("summaryYue must be a non-empty string");
  } else if (rawSummary.trim().length > 1500) {
    errs.push("summaryYue exceeds 1500 characters");
  }

  if (typeof rawCategory !== "string" || !CATEGORY_SET.has(rawCategory.trim())) {
    errs.push(`category must be one of: ${ALLOWED_CATEGORIES.join(" / ")}`);
  }

  let contentYue = "";
  if (rawContent !== undefined) {
    if (typeof rawContent !== "string") {
      errs.push("contentYue must be a string if provided");
    } else if (rawContent.trim().length > 10000) {
      errs.push("contentYue exceeds 10000 characters");
    } else {
      contentYue = rawContent.trim();
    }
  }

  let keyPointsYue = [];
  if (rawKeyPoints !== undefined) {
    if (!Array.isArray(rawKeyPoints)) {
      errs.push("keyPointsYue must be an array of strings if provided");
    } else {
      const cleaned = [];
      for (const kp of rawKeyPoints) {
        if (typeof kp !== "string") {
          errs.push("keyPointsYue items must all be strings");
          break;
        }
        const trimmed = kp.trim();
        if (trimmed) cleaned.push(trimmed);
      }
      if (cleaned.length > 6) {
        errs.push("keyPointsYue must have at most 6 items");
      }
      keyPointsYue = cleaned.slice(0, 4);
    }
  }

  let sourceLang = "";
  if (rawSourceLang !== undefined) {
    if (typeof rawSourceLang !== "string" || !rawSourceLang.trim() || rawSourceLang.trim().length > 10) {
      errs.push("sourceLang must be a short string if provided");
    } else {
      sourceLang = rawSourceLang.trim().toUpperCase();
    }
  }

  if (errs.length > 0) {
    return { error: `${id}: ${errs.join("; ")}` };
  }

  const normalized = {
    id,
    titleYue: rawTitle.trim(),
    summaryYue: rawSummary.trim(),
    category: rawCategory.trim(),
    translationEngine: ENGINE_NAME,
    updatedAt: new Date().toISOString(),
  };
  if (contentYue) normalized.contentYue = contentYue;
  if (keyPointsYue.length > 0) normalized.keyPointsYue = keyPointsYue;
  if (sourceLang) normalized.sourceLang = sourceLang;

  return { entry: normalized };
}

function extractKeyPointsFallback(contentYue, summaryYue) {
  const text = String(contentYue || summaryYue || "").trim();
  if (!text) return [];
  const parts = text.split(/(?:\n+|(?<=[。！？；]))/);
  const points = [];
  const seen = new Set();
  for (const part of parts) {
    const s = part.replace(/\s+/g, " ").replace(/^[\s\-•·]+|[\s\-•·]+$/g, "");
    if (s.length < 18 || s.length > 130) continue;
    const key = s.slice(0, 20);
    if (seen.has(key)) continue;
    seen.add(key);
    points.push(s);
    if (points.length >= 3) break;
  }
  return points;
}

function computeNewsEngineSummary(articles) {
  const real = articles.filter((a) => !a.is_demo);
  if (real.length === 0) return "none";
  const manualCount = real.filter((a) => a.translation_engine === ENGINE_NAME).length;
  const untranslatedCount = real.filter((a) => a.translation_engine === "untranslated").length;
  if (manualCount === real.length) return ENGINE_NAME;
  if (manualCount > 0) return `${ENGINE_NAME} (${manualCount}/${real.length})`;
  if (untranslatedCount === real.length) return "untranslated";
  return "auto-fallback";
}

function cmdMerge(positional, flags) {
  const inputPath = positional[0] ? path.resolve(ROOT, positional[0]) : PENDING_PATH;
  if (!fs.existsSync(inputPath)) {
    throw new Error(`Input file not found: ${path.relative(ROOT, inputPath)}`);
  }

  let incomingRaw;
  try {
    incomingRaw = JSON.parse(fs.readFileSync(inputPath, "utf8"));
  } catch (err) {
    throw new Error(`Failed to parse JSON in ${path.relative(ROOT, inputPath)}: ${err.message}`);
  }

  const news = loadNews();
  const cache = loadCache();
  const articleById = new Map(news.articles.map((a) => [a.id, a]));
  const records = normalizeIncomingRecords(incomingRaw);

  const valid = [];
  const errors = [];
  let skippedEmpty = 0;
  const seenIds = new Set();

  for (let i = 0; i < records.length; i += 1) {
    const res = validateAndNormalizeEntry(records[i], articleById, cache.entries, seenIds);
    if (res.skip) {
      skippedEmpty += 1;
    } else if (res.error) {
      errors.push(`  - [item ${i}] ${res.error}`);
    } else if (res.entry) {
      valid.push(res.entry);
    }
  }

  if (errors.length > 0) {
    console.error(`[ERROR] Validation failed (${errors.length} issue(s)); no files were modified:`);
    for (const msg of errors) console.error(msg);
    process.exitCode = 1;
    return;
  }

  if (valid.length === 0) {
    console.log(
      `[INFO] No completed translations found to merge in ${path.relative(ROOT, inputPath)} ` +
        `(${skippedEmpty} empty/pending item(s) skipped).`
    );
    return;
  }

  if (flags.dryRun) {
    console.log(
      `[DRY-RUN] Validated ${valid.length} translation(s) (${skippedEmpty} empty/pending skipped). ` +
        `No files were modified.`
    );
    return;
  }

  const mergedIds = new Set();
  for (const entry of valid) {
    cache.entries[entry.id] = entry;
    mergedIds.add(entry.id);
  }
  cache.updatedAt = new Date().toISOString();
  cache.count = Object.keys(cache.entries).length;

  let syncedArticles = 0;
  for (const art of news.articles) {
    const entry = cache.entries[art.id];
    if (!entry || !mergedIds.has(art.id)) continue;
    art.title_yue = entry.titleYue;
    art.summary_yue = entry.summaryYue;
    art.content_yue = entry.contentYue || entry.summaryYue;
    art.category = entry.category;
    if (entry.sourceLang) art.source_lang = entry.sourceLang;
    if (entry.keyPointsYue && entry.keyPointsYue.length > 0) {
      art.key_points_yue = entry.keyPointsYue;
    } else {
      const kps = extractKeyPointsFallback(art.content_yue, art.summary_yue);
      if (kps.length > 0) art.key_points_yue = kps;
    }
    art.translation_engine = ENGINE_NAME;
    syncedArticles += 1;
  }

  news.updated_at = new Date().toISOString();
  news.total_active = news.articles.length;
  news.translation_engine = computeNewsEngineSummary(news.articles);

  writeJsonAtomic(CACHE_PATH, cache);
  writeJsonAtomic(NEWS_PATH, news);

  // Remove merged items from pending-translations.json (if present)
  let remainingPending = null;
  if (fs.existsSync(PENDING_PATH)) {
    const pendingRaw = readJson(PENDING_PATH, null);
    if (pendingRaw && Array.isArray(pendingRaw.items)) {
      const remainingItems = pendingRaw.items.filter((item) => item && !mergedIds.has(item.id));
      const missingNow = getMissingArticles(news.articles, cache.entries, false);
      pendingRaw.updatedAt = new Date().toISOString();
      pendingRaw.totalMissingFromCache = missingNow.length;
      pendingRaw.untranslatedInMissing = missingNow.filter(
        (a) => a.translation_engine === "untranslated"
      ).length;
      pendingRaw.exportedCount = remainingItems.length;
      pendingRaw.items = remainingItems;
      writeJsonAtomic(PENDING_PATH, pendingRaw);
      remainingPending = remainingItems.length;
    }
  }

  const remainingText =
    remainingPending === null ? "" : ` Pending file now has ${remainingPending} item(s).`;
  console.log(
    `[OK] Merged ${valid.length} translation(s) into ${path.relative(ROOT, CACHE_PATH)} ` +
      `(total cached: ${cache.count}), synced ${syncedArticles} article(s) in ${path.relative(ROOT, NEWS_PATH)}.` +
      remainingText
  );
  if (skippedEmpty > 0) {
    console.log(`[INFO] Left ${skippedEmpty} unfilled item(s) untouched.`);
  }
}

function cmdStatus() {
  const news = loadNews();
  const cache = loadCache();
  const real = news.articles.filter((a) => !a.is_demo);
  const missingAll = getMissingArticles(real, cache.entries, false);
  const untranslated = real.filter((a) => a.translation_engine === "untranslated").length;
  const manualCount = real.filter((a) => a.translation_engine === ENGINE_NAME).length;
  let pendingFileCount = 0;
  if (fs.existsSync(PENDING_PATH)) {
    const p = readJson(PENDING_PATH, {});
    if (Array.isArray(p.items)) pendingFileCount = p.items.length;
  }

  console.log(`Active articles:        ${real.length}`);
  console.log(`Cached (manual):        ${cache.count} (synced in news.json: ${manualCount})`);
  console.log(`Missing from cache:     ${missingAll.length}`);
  console.log(`Currently untranslated: ${untranslated}`);
  console.log(`In pending file:        ${pendingFileCount}`);
}

function main() {
  const [command, ...rest] = process.argv.slice(2);
  try {
    const { positional, flags } = parseFlags(rest);
    if (command === "export") {
      cmdExport(flags);
    } else if (command === "merge") {
      cmdMerge(positional, flags);
    } else if (command === "status") {
      cmdStatus();
    } else {
      console.error(
        "Usage:\n" +
          "  node scripts/manual_translations.mjs export [--limit N] [--only-untranslated] [--out path]\n" +
          "  node scripts/manual_translations.mjs merge [inputPath] [--dry-run]\n" +
          "  node scripts/manual_translations.mjs status"
      );
      process.exitCode = 1;
    }
  } catch (err) {
    console.error(`[ERROR] ${err.message}`);
    process.exitCode = 1;
  }
}

main();
