#!/usr/bin/env python3
"""
Fetch daily AI / IT news from multilingual RSS & Hacker News APIs,
translate headlines/summaries/key points into natural Hong Kong Cantonese (廣東話),
and persist active + monthly archive JSON files for GitHub Pages.

Translation priority:
  1. Gemini API (GEMINI_API_KEY)         — Best natural Hong Kong Cantonese
  2. OpenAI-compatible API (OPENAI_API_KEY + optional OPENAI_BASE_URL / OPENAI_MODEL)
  3. Google Translate `tl=yue` fallback  — Free zero-key fallback when no LLM key is set
"""

from __future__ import annotations

import hashlib
import html
import json
import os
import re
import sys
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import feedparser
import requests
from bs4 import BeautifulSoup

ROOT = Path(__file__).resolve().parent.parent
CONFIG_PATH = ROOT / "config" / "sources.json"
DATA_DIR = ROOT / "data"
ARCHIVE_DIR = DATA_DIR / "archive"
NEWS_PATH = DATA_DIR / "news.json"

HK_TZ = timezone(timedelta(hours=8))
CATEGORIES = ["AI 模型", "開發工具", "硬件晶片", "網絡安全", "商業動態", "開源"]
USER_AGENT = "CantoneseTechDailyBot/1.0 (+https://github.com/)"

SYSTEM_PROMPT = """你係一位專業嘅香港科技新聞編輯，專門將任何語言（英文、日文、韓文、繁體/簡體中文、歐洲語言等）嘅 AI 同 IT 新聞，改寫成地道、自然、易睇嘅**香港廣東話（口語 + 專業科技寫法）**。

寫作規則：
1. 用自然香港廣東話，例如「嘅、係、冇、咗、啲、佢、嚟、點解、點樣、而家、同埋、但係」，唔好用書面普通話（避免「的、是、沒有、如何、而且、他們」）。
2. 保留香港 IT 人慣用嘅英文術語，唔好硬譯（例如 AI、LLM、GPU、API、Agent、OpenAI、RAG、Kubernetes、Transformer、NVIDIA、Open Source）。
3. 標題簡潔有力（建議 18-32 字），摘要 2-3 句講清楚發生咩事同點解重要。
4. 提供 2-3 點 `key_points_yue` 重點速睇（每點一句短句）。
5. 準確忠於原文，唔好自行加插原文冇講嘅數據或結論。
6. 幫每條新聞揀最啱嘅分類，只可揀以下其中一個：AI 模型、開發工具、硬件晶片、網絡安全、商業動態、開源。
7. 必須嚴格輸出 JSON Array，唔好加 markdown code fence 或多餘解釋。"""


def clean_html(raw: str, max_len: int = 480) -> str:
    if not raw:
        return ""
    soup = BeautifulSoup(raw, "html.parser")
    text = soup.get_text(" ", strip=True)
    text = html.unescape(re.sub(r"\s+", " ", text)).strip()
    if len(text) > max_len:
        text = text[: max_len - 1].rstrip() + "…"
    return text


def make_article_id(url: str, title: str) -> str:
    key = (url.strip().lower() or title.strip().lower()).encode("utf-8")
    return hashlib.sha256(key).hexdigest()[:14]


def parse_published(entry: Any) -> datetime:
    for field in ("published_parsed", "updated_parsed", "created_parsed"):
        parsed = entry.get(field)
        if parsed:
            try:
                return datetime(*parsed[:6], tzinfo=timezone.utc).astimezone(HK_TZ)
            except Exception:
                pass
    return datetime.now(HK_TZ)


def load_json(path: Path, default: Any) -> Any:
    if not path.exists():
        return default
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return default


def save_json(path: Path, payload: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def fetch_source(source: dict[str, Any], limit: int) -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = []
    source_type = source.get("type", "rss")
    url = source["url"]
    headers = {"User-Agent": USER_AGENT}

    try:
        if source_type == "hn_algolia":
            resp = requests.get(url, headers=headers, timeout=20)
            resp.raise_for_status()
            hits = resp.json().get("hits", [])[:limit]
            for hit in hits:
                title = (hit.get("title") or "").strip()
                link = hit.get("url") or f"https://news.ycombinator.com/item?id={hit.get('objectID')}"
                if not title:
                    continue
                created_at = hit.get("created_at")
                if created_at:
                    dt = datetime.fromisoformat(created_at.replace("Z", "+00:00")).astimezone(HK_TZ)
                else:
                    dt = datetime.now(HK_TZ)
                points = hit.get("points") or 0
                comments = hit.get("num_comments") or 0
                excerpt = clean_html(hit.get("story_text") or f"Hacker News discussion ({points} points, {comments} comments).")
                items.append({
                    "id": make_article_id(link, title),
                    "url": link,
                    "title_orig": title,
                    "summary_orig": excerpt,
                    "source": source["name"],
                    "source_lang": source.get("lang", "EN").upper(),
                    "category": source.get("category", "AI 模型"),
                    "published_at": dt.isoformat(),
                    "is_demo": False,
                })
        else:
            resp = requests.get(url, headers=headers, timeout=20)
            resp.raise_for_status()
            feed = feedparser.parse(resp.content)
            for entry in feed.entries[:limit]:
                title = clean_html(entry.get("title", ""), max_len=240)
                link = (entry.get("link") or "").strip()
                if not title or not link:
                    continue
                raw_summary = entry.get("summary") or entry.get("description") or ""
                if not raw_summary and entry.get("content"):
                    raw_summary = entry["content"][0].get("value", "")
                summary = clean_html(raw_summary, max_len=480) or title
                dt = parse_published(entry)
                items.append({
                    "id": make_article_id(link, title),
                    "url": link,
                    "title_orig": title,
                    "summary_orig": summary,
                    "source": source["name"],
                    "source_lang": source.get("lang", "EN").upper(),
                    "category": source.get("category", "AI 模型"),
                    "published_at": dt.isoformat(),
                    "is_demo": False,
                })
    except Exception as exc:
        print(f"[WARN] Failed to fetch {source['name']} ({url}): {exc}", file=sys.stderr)

    return items


def strip_json_fences(text: str) -> str:
    text = text.strip()
    if text.startswith("```"):
        text = re.sub(r"^```(?:json)?\s*", "", text)
        text = re.sub(r"\s*```$", "", text)
    return text.strip()


def translate_batch_gemini(batch: list[dict[str, Any]], api_key: str) -> list[dict[str, Any]]:
    model = os.getenv("GEMINI_MODEL", "gemini-2.5-flash").strip() or "gemini-2.5-flash"
    endpoint = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"

    prompt_payload = [
        {
            "id": item["id"],
            "lang": item["source_lang"],
            "source": item["source"],
            "default_category": item["category"],
            "title": item["title_orig"],
            "summary": item["summary_orig"],
        }
        for item in batch
    ]

    user_prompt = (
        "請將以下每一條新聞由原文語言改寫成自然香港廣東話，並輸出對應 JSON Array。\n"
        "每個 object 必須包含：id, source_lang, category, title_yue, summary_yue, key_points_yue (2-3 點字串陣列)。\n\n"
        + json.dumps(prompt_payload, ensure_ascii=False)
    )

    body = {
        "system_instruction": {"parts": [{"text": SYSTEM_PROMPT}]},
        "contents": [{"parts": [{"text": user_prompt}]}],
        "generationConfig": {
            "temperature": 0.3,
            "responseMimeType": "application/json",
        },
    }

    resp = requests.post(
        endpoint,
        headers={"Content-Type": "application/json", "x-goog-api-key": api_key},
        json=body,
        timeout=90,
    )
    resp.raise_for_status()
    data = resp.json()
    raw_text = data["candidates"][0]["content"]["parts"][0]["text"]
    return json.loads(strip_json_fences(raw_text))


def translate_batch_openai_compatible(batch: list[dict[str, Any]], api_key: str) -> list[dict[str, Any]]:
    base_url = os.getenv("OPENAI_BASE_URL", "https://api.openai.com/v1").rstrip("/")
    model = os.getenv("OPENAI_MODEL", "gpt-4o-mini").strip() or "gpt-4o-mini"

    prompt_payload = [
        {
            "id": item["id"],
            "lang": item["source_lang"],
            "source": item["source"],
            "default_category": item["category"],
            "title": item["title_orig"],
            "summary": item["summary_orig"],
        }
        for item in batch
    ]

    user_prompt = (
        "請將以下每一條新聞由原文語言改寫成自然香港廣東話，並輸出對應 JSON Array。\n"
        "每個 object 必須包含：id, source_lang, category, title_yue, summary_yue, key_points_yue (2-3 點字串陣列)。\n\n"
        + json.dumps(prompt_payload, ensure_ascii=False)
    )

    resp = requests.post(
        f"{base_url}/chat/completions",
        headers={
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
        },
        json={
            "model": model,
            "temperature": 0.3,
            "messages": [
                {"role": "system", "content": SYSTEM_PROMPT},
                {"role": "user", "content": user_prompt},
            ],
        },
        timeout=90,
    )
    resp.raise_for_status()
    raw_text = resp.json()["choices"][0]["message"]["content"]
    return json.loads(strip_json_fences(raw_text))


MYMEMORY_LANG_MAP = {
    "EN": "en",
    "JA": "ja",
    "KO": "ko",
    "ZH": "zh-TW",
    "FR": "fr",
    "DE": "de",
    "ES": "es",
}


def _chunk_text_utf8(text: str, max_bytes: int = 420) -> list[str]:
    text = text.strip()
    if not text:
        return []
    if len(text.encode("utf-8")) <= max_bytes:
        return [text]
    chunks: list[str] = []
    cur = ""
    for part in re.split(r"(?<=[。！？.!?\n])\s*", text):
        if not part:
            continue
        candidate = f"{cur} {part}".strip() if cur else part
        if len(candidate.encode("utf-8")) <= max_bytes:
            cur = candidate
        else:
            if cur:
                chunks.append(cur)
            if len(part.encode("utf-8")) <= max_bytes:
                cur = part
            else:
                # Hard slice long single sentence safely by character boundary
                buf = ""
                for ch in part:
                    if len((buf + ch).encode("utf-8")) > max_bytes:
                        chunks.append(buf)
                        buf = ch
                    else:
                        buf += ch
                cur = buf
    if cur:
        chunks.append(cur)
    return chunks


def mymemory_translate_yue(text: str, source_lang: str) -> str:
    if not text.strip():
        return ""
    src = MYMEMORY_LANG_MAP.get(source_lang.upper(), "en")
    out_parts: list[str] = []
    email = os.getenv("MYMEMORY_EMAIL", "").strip()
    for chunk in _chunk_text_utf8(text, max_bytes=400)[:2]:
        params = {"q": chunk, "langpair": f"{src}|yue"}
        if email:
            params["de"] = email
        resp = requests.get(
            "https://api.mymemory.translated.net/get",
            params=params,
            headers={"User-Agent": USER_AGENT},
            timeout=20,
        )
        resp.raise_for_status()
        payload = resp.json()
        if str(payload.get("responseStatus")) != "200":
            raise RuntimeError(f"MyMemory status {payload.get('responseStatus')}")
        translated = (payload.get("responseData") or {}).get("translatedText", "").strip()
        if not translated or "MYMEMORY WARNING" in translated.upper():
            raise RuntimeError("MyMemory returned empty or quota warning")
        out_parts.append(html.unescape(translated))
        time.sleep(0.15)
    return " ".join(out_parts).strip()


def google_translate_yue(text: str) -> str:
    if not text.strip():
        return ""
    resp = requests.get(
        "https://translate.googleapis.com/translate_a/single",
        params={"client": "gtx", "sl": "auto", "tl": "yue", "dt": "t", "q": text},
        headers={"User-Agent": USER_AGENT},
        timeout=15,
    )
    resp.raise_for_status()
    data = resp.json()
    return "".join(seg[0] for seg in data[0] if seg and seg[0]).strip()


def translate_articles(items: list[dict[str, Any]]) -> tuple[list[dict[str, Any]], str]:
    if not items:
        return [], "none"

    gemini_key = os.getenv("GEMINI_API_KEY", "").strip()
    openai_key = os.getenv("OPENAI_API_KEY", "").strip()

    batch_size = 8
    translated_map: dict[str, dict[str, Any]] = {}
    llm_engine = ""

    if gemini_key:
        llm_engine = f"gemini ({os.getenv('GEMINI_MODEL', 'gemini-2.5-flash')})"
        for i in range(0, len(items), batch_size):
            batch = items[i : i + batch_size]
            try:
                results = translate_batch_gemini(batch, gemini_key)
                for row in results:
                    if isinstance(row, dict) and row.get("id"):
                        translated_map[row["id"]] = row
                time.sleep(0.5)
            except Exception as exc:
                print(f"[WARN] Gemini batch {i} failed: {exc}", file=sys.stderr)

    elif openai_key:
        llm_engine = f"openai-compatible ({os.getenv('OPENAI_MODEL', 'gpt-4o-mini')})"
        for i in range(0, len(items), batch_size):
            batch = items[i : i + batch_size]
            try:
                results = translate_batch_openai_compatible(batch, openai_key)
                for row in results:
                    if isinstance(row, dict) and row.get("id"):
                        translated_map[row["id"]] = row
                time.sleep(0.5)
            except Exception as exc:
                print(f"[WARN] OpenAI-compatible batch {i} failed: {exc}", file=sys.stderr)

    google_blocked = False
    mymemory_blocked = False
    engines_seen: list[str] = []

    enriched: list[dict[str, Any]] = []
    for item in items:
        t = translated_map.get(item["id"])
        if t:
            cat = t.get("category") if t.get("category") in CATEGORIES else item["category"]
            kps = t.get("key_points_yue")
            if not isinstance(kps, list):
                kps = []
            engines_seen.append(llm_engine)
            enriched.append({
                **item,
                "source_lang": (t.get("source_lang") or item["source_lang"]).upper(),
                "category": cat,
                "title_yue": (t.get("title_yue") or item["title_orig"]).strip(),
                "summary_yue": (t.get("summary_yue") or item["summary_orig"]).strip(),
                "key_points_yue": [str(x).strip() for x in kps[:3] if str(x).strip()],
                "translation_engine": llm_engine,
            })
            continue

        title_yue = ""
        summary_yue = ""
        eng = "untranslated"

        # Free fallback #1: Official MyMemory REST API (reliable on GitHub Actions IPs, supports |yue)
        if not mymemory_blocked:
            try:
                title_yue = mymemory_translate_yue(item["title_orig"], item["source_lang"])
                summary_yue = mymemory_translate_yue(item["summary_orig"], item["source_lang"])
                eng = "mymemory-yue"
            except Exception as exc:
                print(f"[WARN] MyMemory fallback failed for {item['id']}: {exc}", file=sys.stderr)
                if "quota" in str(exc).lower() or "429" in str(exc):
                    mymemory_blocked = True

        # Free fallback #2: Google Translate unofficial endpoint (circuit-break on 429)
        if eng == "untranslated" and not google_blocked:
            try:
                title_yue = google_translate_yue(item["title_orig"])
                summary_yue = google_translate_yue(item["summary_orig"])
                eng = "google-yue"
            except Exception as exc:
                print(f"[WARN] Google Translate fallback failed for {item['id']}: {exc}", file=sys.stderr)
                if "429" in str(exc):
                    google_blocked = True
                    print("[WARN] Google Translate returned 429; skipping further requests this run.", file=sys.stderr)

        if eng == "untranslated":
            title_yue = item["title_orig"]
            summary_yue = item["summary_orig"]

        engines_seen.append(eng)
        enriched.append({
            **item,
            "title_yue": title_yue,
            "summary_yue": summary_yue,
            "key_points_yue": [],
            "translation_engine": eng,
        })

    if llm_engine and llm_engine in engines_seen:
        engine_summary = llm_engine
    elif "mymemory-yue" in engines_seen:
        engine_summary = "mymemory-yue"
    elif "google-yue" in engines_seen:
        engine_summary = "google-yue"
    else:
        engine_summary = "untranslated"

    return enriched, engine_summary


def split_active_and_archive(articles: list[dict[str, Any]], archive_days: int) -> tuple[list[dict[str, Any]], dict[str, list[dict[str, Any]]]]:
    cutoff = datetime.now(HK_TZ) - timedelta(days=archive_days)
    active: list[dict[str, Any]] = []
    monthly: dict[str, list[dict[str, Any]]] = {}

    for art in articles:
        try:
            dt = datetime.fromisoformat(art["published_at"].replace("Z", "+00:00")).astimezone(HK_TZ)
        except Exception:
            dt = datetime.now(HK_TZ)
        if dt >= cutoff:
            active.append(art)
        else:
            ym = dt.strftime("%Y-%m")
            monthly.setdefault(ym, []).append(art)

    active.sort(key=lambda x: x.get("published_at", ""), reverse=True)
    return active, monthly


def merge_articles(existing: list[dict[str, Any]], incoming: list[dict[str, Any]]) -> list[dict[str, Any]]:
    by_id: dict[str, dict[str, Any]] = {}
    for art in existing:
        if not art.get("is_demo"):
            by_id[art["id"]] = art
    for art in incoming:
        by_id[art["id"]] = art
    merged = list(by_id.values())
    merged.sort(key=lambda x: x.get("published_at", ""), reverse=True)
    return merged


def main() -> int:
    config = load_json(CONFIG_PATH, {})
    sources = config.get("sources", [])
    limit = int(os.getenv("MAX_ITEMS_PER_SOURCE", config.get("max_items_per_source", 6)))
    archive_days = int(os.getenv("ARCHIVE_AFTER_DAYS", config.get("default_archive_days", 30)))

    existing_payload = load_json(NEWS_PATH, {"articles": []})
    existing_articles = existing_payload.get("articles", [])
    existing_translated_ids = {
        a["id"]
        for a in existing_articles
        if not a.get("is_demo") and a.get("translation_engine") != "untranslated"
    }
    retry_untranslated = [
        a for a in existing_articles
        if not a.get("is_demo") and a.get("translation_engine") == "untranslated"
    ]

    fetched: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    for src in sources:
        for item in fetch_source(src, limit=limit):
            if item["id"] in seen_ids or item["id"] in existing_translated_ids:
                continue
            seen_ids.add(item["id"])
            fetched.append(item)

    # Also re-queue any previously untranslated articles not already re-fetched
    for old_art in retry_untranslated:
        if old_art["id"] not in seen_ids:
            seen_ids.add(old_art["id"])
            fetched.append({
                "id": old_art["id"],
                "url": old_art["url"],
                "title_orig": old_art["title_orig"],
                "summary_orig": old_art["summary_orig"],
                "source": old_art["source"],
                "source_lang": old_art["source_lang"],
                "category": old_art["category"],
                "published_at": old_art["published_at"],
                "is_demo": False,
            })

    print(f"[INFO] Fetched/re-queued {len(fetched)} articles ({len(retry_untranslated)} retries) from {len(sources)} sources.")

    if fetched:
        translated_new, engine_used = translate_articles(fetched)
    else:
        translated_new, engine_used = [], existing_payload.get("translation_engine", "none")

    all_articles = merge_articles(existing_articles, translated_new)
    if not all_articles and existing_articles:
        # Keep existing demo data if network fetch returned zero items on first run
        all_articles = existing_articles

    active, older_by_month = split_active_and_archive(all_articles, archive_days=archive_days)

    # Persist older articles into local repo monthly archive files
    archived_months: list[dict[str, Any]] = []
    ARCHIVE_DIR.mkdir(parents=True, exist_ok=True)
    for ym, items in sorted(older_by_month.items(), reverse=True):
        mpath = ARCHIVE_DIR / f"{ym}.json"
        existing_month = load_json(mpath, {"month": ym, "articles": []})
        merged_month = merge_articles(existing_month.get("articles", []), items)
        save_json(mpath, {
            "month": ym,
            "updated_at": datetime.now(HK_TZ).isoformat(),
            "count": len(merged_month),
            "articles": merged_month,
        })

    for mpath in sorted(ARCHIVE_DIR.glob("*.json"), reverse=True):
        mdata = load_json(mpath, {})
        archived_months.append({
            "month": mdata.get("month", mpath.stem),
            "file": f"data/archive/{mpath.name}",
            "count": len(mdata.get("articles", [])),
            "updated_at": mdata.get("updated_at", ""),
        })

    save_json(NEWS_PATH, {
        "updated_at": datetime.now(HK_TZ).isoformat(),
        "translation_engine": engine_used,
        "archive_after_days": archive_days,
        "total_active": len(active),
        "available_months": archived_months,
        "articles": active,
    })

    print(f"[INFO] Saved {len(active)} active articles and {len(archived_months)} local archive months.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
