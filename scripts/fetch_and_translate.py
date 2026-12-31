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
TRANSLATIONS_CACHE_PATH = DATA_DIR / "translations-cache.json"
MANUAL_ENGINE_NAME = "manual-agent-batch"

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


BROWSER_UA = (
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36"
)
BOILERPLATE_RE = re.compile(
    r"(cookie|subscribe|newsletter|sign up|privacy policy|all rights reserved|"
    r"advertisement|terms of service|accept all|javascript|enable js|read more on|"
    r"follow us on|share this article|copyright ©|무단전재|転載|無断複写|版權所有)",
    re.I,
)


def clean_html(raw: str, max_len: int = 1200) -> str:
    if not raw:
        return ""
    soup = BeautifulSoup(raw, "html.parser")
    text = soup.get_text(" ", strip=True)
    text = html.unescape(re.sub(r"\s+", " ", text)).strip()
    if len(text) > max_len:
        text = text[: max_len - 1].rstrip() + "…"
    return text


def decode_html_bytes(resp: requests.Response) -> str:
    raw = resp.content[:350000]
    ctype = (resp.headers.get("Content-Type") or "").lower()
    m = re.search(r"charset=([\w\-]+)", ctype)
    enc = m.group(1) if m else ""
    if not enc:
        head_sniff = raw[:2048].decode("ascii", errors="ignore")
        m2 = re.search(r"charset=[\"']?([\w\-]+)", head_sniff, re.I)
        if m2:
            enc = m2.group(1)
    if not enc:
        enc = resp.apparent_encoding or "utf-8"
    try:
        return raw.decode(enc, errors="replace")
    except Exception:
        return raw.decode("utf-8", errors="replace")


def extract_article_paragraphs(url: str, max_paras: int = 4, max_chars: int = 1100) -> list[str]:
    if not url or not url.startswith(("http://", "https://")):
        return []
    if "news.ycombinator.com/item?" in url or url.lower().endswith(".pdf"):
        return []
    try:
        resp = requests.get(
            url,
            headers={"User-Agent": BROWSER_UA, "Accept-Language": "zh-HK,zh-TW,zh,ja,ko,en;q=0.8"},
            timeout=12,
        )
        if resp.status_code != 200:
            return []
        ctype = (resp.headers.get("Content-Type") or "").lower()
        if "html" not in ctype and "xml" not in ctype:
            return []
        page_html = decode_html_bytes(resp)
        soup = BeautifulSoup(page_html, "html.parser")
        for tag in soup(["script", "style", "noscript", "nav", "header", "footer", "aside", "form", "svg", "figure", "button"]):
            tag.decompose()
        root = soup.find("article") or soup.find("main") or soup.body or soup
        paras: list[str] = []
        total_len = 0
        for p in root.find_all("p"):
            txt = html.unescape(re.sub(r"\s+", " ", p.get_text(" ", strip=True))).strip()
            if len(txt) < 35:
                continue
            if BOILERPLATE_RE.search(txt) and len(txt) < 200:
                continue
            if txt in paras:
                continue
            if len(txt) > 420:
                txt = txt[:419].rstrip() + "…"
            paras.append(txt)
            total_len += len(txt)
            if len(paras) >= max_paras or total_len >= max_chars:
                break
        if not paras:
            meta = soup.find("meta", attrs={"property": "og:description"}) or soup.find("meta", attrs={"name": "description"})
            if meta and meta.get("content"):
                desc = html.unescape(re.sub(r"\s+", " ", meta["content"])).strip()
                if len(desc) >= 40:
                    paras.append(desc[:420])
        return paras
    except Exception:
        return []


def extract_key_points_from_text(content_yue: str, summary_yue: str) -> list[str]:
    text = (content_yue or summary_yue or "").strip()
    if not text or text.startswith("黑客新聞討論（"):
        return []
    raw_parts = re.split(r"(?:\n+|(?<=[。！？；]))", text)
    points: list[str] = []
    seen: set[str] = set()
    for part in raw_parts:
        s = re.sub(r"\s+", " ", part).strip(" -•·")
        if len(s) < 18 or len(s) > 130:
            continue
        norm = s[:20]
        if norm in seen:
            continue
        seen.add(norm)
        points.append(s)
        if len(points) >= 3:
            break
    return points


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
        if source_type in ("hn_algolia", "hn_algolia_recent_top"):
            req_url = url
            if source_type == "hn_algolia_recent_top":
                since = int(time.time()) - 7 * 86400
                min_pts = int(source.get("min_points", 15))
                sep = "&" if "?" in url else "?"
                req_url = f"{url}{sep}numericFilters=points%3E%3D{min_pts},created_at_i%3E{since}"
            resp = requests.get(req_url, headers=headers, timeout=20)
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
                story_txt = clean_html(hit.get("story_text") or "", max_len=1100)
                paras = [story_txt] if len(story_txt) >= 60 else extract_article_paragraphs(link)
                meta_line = f"Hacker News discussion ({points} points, {comments} comments)."
                if paras:
                    summary = paras[0][:340]
                    content = "\n\n".join(paras)
                    detail_fetched = True
                else:
                    summary = story_txt or meta_line
                    content = summary
                    detail_fetched = False
                items.append({
                    "id": make_article_id(link, title),
                    "url": link,
                    "title_orig": title,
                    "summary_orig": summary,
                    "content_orig": content,
                    "hn_points": points,
                    "hn_comments": comments,
                    "detail_fetched": detail_fetched,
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
                rss_summary = clean_html(raw_summary, max_len=1100) or title
                paras = extract_article_paragraphs(link)
                if paras and sum(len(x) for x in paras) > len(rss_summary):
                    summary = paras[0][:340]
                    content = "\n\n".join(paras)
                    detail_fetched = True
                else:
                    summary = rss_summary[:340]
                    content = rss_summary
                    detail_fetched = len(rss_summary) >= 300
                dt = parse_published(entry)
                items.append({
                    "id": make_article_id(link, title),
                    "url": link,
                    "title_orig": title,
                    "summary_orig": summary,
                    "content_orig": content,
                    "detail_fetched": detail_fetched,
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
            "content": (item.get("content_orig") or item["summary_orig"])[:1200],
        }
        for item in batch
    ]

    user_prompt = (
        "請將以下每一條新聞由原文語言改寫成詳細、自然嘅香港廣東話，並輸出對應 JSON Array。\n"
        "每個 object 必須包含：id, source_lang, category, title_yue, summary_yue（2 句精簡導讀）, "
        "content_yue（分段詳細廣東話內容，保留關鍵數據同背景，用 \\n\\n 分段）, key_points_yue (3-4 點字串陣列)。\n\n"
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
            "content": (item.get("content_orig") or item["summary_orig"])[:1200],
        }
        for item in batch
    ]

    user_prompt = (
        "請將以下每一條新聞由原文語言改寫成詳細、自然嘅香港廣東話，並輸出對應 JSON Array。\n"
        "每個 object 必須包含：id, source_lang, category, title_yue, summary_yue（2 句精簡導讀）, "
        "content_yue（分段詳細廣東話內容，保留關鍵數據同背景，用 \\n\\n 分段）, key_points_yue (3-4 點字串陣列)。\n\n"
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


def mymemory_translate_yue(text: str, source_lang: str, max_chunks: int = 4) -> str:
    if not text.strip():
        return ""
    src = MYMEMORY_LANG_MAP.get(source_lang.upper(), "en")
    out_parts: list[str] = []
    email = os.getenv("MYMEMORY_EMAIL", "").strip()
    for chunk in _chunk_text_utf8(text, max_bytes=420)[:max_chunks]:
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


def translate_paragraphs_yue(content_orig: str, source_lang: str, fn: Any) -> str:
    paras = [p.strip() for p in (content_orig or "").split("\n\n") if p.strip()]
    if not paras:
        return ""
    translated_paras: list[str] = []
    for p in paras[:4]:
        tr = fn(p)
        if tr:
            translated_paras.append(tr)
    return "\n\n".join(translated_paras).strip()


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
        content_orig = (item.get("content_orig") or item.get("summary_orig") or "").strip()
        t = translated_map.get(item["id"])
        if t:
            cat = t.get("category") if t.get("category") in CATEGORIES else item["category"]
            kps = t.get("key_points_yue")
            if not isinstance(kps, list):
                kps = []
            sum_yue = (t.get("summary_yue") or item["summary_orig"]).strip()
            cnt_yue = (t.get("content_yue") or sum_yue).strip()
            kps_clean = [str(x).strip() for x in kps[:4] if str(x).strip()] or extract_key_points_from_text(cnt_yue, sum_yue)
            engines_seen.append(llm_engine)
            enriched.append({
                **item,
                "content_orig": content_orig,
                "source_lang": (t.get("source_lang") or item["source_lang"]).upper(),
                "category": cat,
                "title_yue": (t.get("title_yue") or item["title_orig"]).strip(),
                "summary_yue": sum_yue,
                "content_yue": cnt_yue,
                "key_points_yue": kps_clean,
                "translation_engine": llm_engine,
            })
            continue

        title_yue = ""
        summary_yue = ""
        content_yue = ""
        eng = "untranslated"

        # Free fallback #1: Official MyMemory REST API (reliable on GitHub Actions IPs, supports |yue)
        if not mymemory_blocked:
            try:
                title_yue = mymemory_translate_yue(item["title_orig"], item["source_lang"], max_chunks=2)
                content_yue = translate_paragraphs_yue(
                    content_orig,
                    item["source_lang"],
                    lambda p: mymemory_translate_yue(p, item["source_lang"], max_chunks=2),
                )
                first_para = content_yue.split("\n\n")[0].strip() if content_yue else ""
                summary_yue = first_para or mymemory_translate_yue(item["summary_orig"], item["source_lang"], max_chunks=2)
                eng = "mymemory-yue"
            except Exception as exc:
                print(f"[WARN] MyMemory fallback failed for {item['id']}: {exc}", file=sys.stderr)
                if "quota" in str(exc).lower() or "429" in str(exc):
                    mymemory_blocked = True

        # Free fallback #2: Google Translate unofficial endpoint (circuit-break on 429)
        if eng == "untranslated" and not google_blocked:
            try:
                title_yue = google_translate_yue(item["title_orig"])
                content_yue = translate_paragraphs_yue(
                    content_orig,
                    item["source_lang"],
                    google_translate_yue,
                )
                first_para = content_yue.split("\n\n")[0].strip() if content_yue else ""
                summary_yue = first_para or google_translate_yue(item["summary_orig"])
                eng = "google-yue"
            except Exception as exc:
                print(f"[WARN] Google Translate fallback failed for {item['id']}: {exc}", file=sys.stderr)
                if "429" in str(exc):
                    google_blocked = True
                    print("[WARN] Google Translate returned 429; skipping further requests this run.", file=sys.stderr)

        if eng == "untranslated":
            title_yue = item["title_orig"]
            summary_yue = item["summary_orig"]
            content_yue = content_orig

        kps_clean = extract_key_points_from_text(content_yue, summary_yue) if eng != "untranslated" else []
        engines_seen.append(eng)
        enriched.append({
            **item,
            "content_orig": content_orig,
            "title_yue": title_yue,
            "summary_yue": summary_yue,
            "content_yue": content_yue,
            "key_points_yue": kps_clean,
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


def load_manual_translations_cache() -> dict[str, dict[str, Any]]:
    payload = load_json(TRANSLATIONS_CACHE_PATH, {})
    if not isinstance(payload, dict):
        return {}
    entries = payload.get("entries")
    if isinstance(entries, dict):
        return {k: v for k, v in entries.items() if isinstance(v, dict)}
    return {}


def apply_manual_cache(articles: list[dict[str, Any]], cache_entries: dict[str, dict[str, Any]]) -> int:
    applied = 0
    for art in articles:
        art_id = art.get("id")
        entry = cache_entries.get(art_id) if art_id else None
        if not entry:
            continue
        title_yue = str(entry.get("titleYue") or entry.get("title_yue") or "").strip()
        summary_yue = str(entry.get("summaryYue") or entry.get("summary_yue") or "").strip()
        if not title_yue or not summary_yue:
            continue
        art["title_yue"] = title_yue
        art["summary_yue"] = summary_yue
        content_yue = str(entry.get("contentYue") or entry.get("content_yue") or "").strip()
        art["content_yue"] = content_yue or summary_yue
        cat = str(entry.get("category") or "").strip()
        if cat in CATEGORIES:
            art["category"] = cat
        src_lang = str(entry.get("sourceLang") or entry.get("source_lang") or "").strip().upper()
        if src_lang:
            art["source_lang"] = src_lang
        kps = entry.get("keyPointsYue") or entry.get("key_points_yue")
        if isinstance(kps, list):
            kps_clean = [str(x).strip() for x in kps[:4] if str(x).strip()]
            if kps_clean:
                art["key_points_yue"] = kps_clean
        art["translation_engine"] = MANUAL_ENGINE_NAME
        applied += 1
    return applied


def main() -> int:
    config = load_json(CONFIG_PATH, {})
    sources = config.get("sources", [])
    limit = int(os.getenv("MAX_ITEMS_PER_SOURCE", config.get("max_items_per_source", 6)))
    archive_days = int(os.getenv("ARCHIVE_AFTER_DAYS", config.get("default_archive_days", 30)))
    max_enrich = int(os.getenv("MAX_ENRICH_PER_RUN", "16"))

    manual_cache = load_manual_translations_cache()
    existing_payload = load_json(NEWS_PATH, {"articles": []})
    existing_articles = existing_payload.get("articles", [])
    existing_translated_ids = {
        a["id"]
        for a in existing_articles
        if not a.get("is_demo") and a.get("translation_engine") != "untranslated"
    } | set(manual_cache.keys())
    retry_untranslated = [
        a for a in existing_articles
        if not a.get("is_demo")
        and a.get("translation_engine") == "untranslated"
        and a.get("id") not in manual_cache
    ]

    fetched: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    for src in sources:
        for item in fetch_source(src, limit=limit):
            if item["id"] in seen_ids or item["id"] in existing_translated_ids:
                continue
            seen_ids.add(item["id"])
            fetched.append(item)

    # Re-queue any previously untranslated articles not already re-fetched
    for old_art in retry_untranslated:
        if old_art["id"] not in seen_ids:
            seen_ids.add(old_art["id"])
            paras = extract_article_paragraphs(old_art.get("url", ""))
            content_orig = "\n\n".join(paras) if paras else (old_art.get("content_orig") or old_art.get("summary_orig", ""))
            summary_orig = paras[0][:340] if paras else old_art.get("summary_orig", "")
            fetched.append({
                "id": old_art["id"],
                "url": old_art["url"],
                "title_orig": old_art["title_orig"],
                "summary_orig": summary_orig,
                "content_orig": content_orig,
                "detail_fetched": bool(paras),
                "source": old_art["source"],
                "source_lang": old_art["source_lang"],
                "category": old_art["category"],
                "published_at": old_art["published_at"],
                "is_demo": False,
            })

    # Backfill richer multi-paragraph detail for newest short/teaser existing articles
    enriched_count = 0
    if max_enrich > 0:
        candidates = sorted(
            [
                a for a in existing_articles
                if not a.get("is_demo")
                and a["id"] not in seen_ids
                and a["id"] not in manual_cache
                and a.get("translation_engine") != MANUAL_ENGINE_NAME
                and not a.get("detail_fetched")
                and len(a.get("content_yue") or a.get("summary_yue") or "") < 260
            ],
            key=lambda x: x.get("published_at", ""),
            reverse=True,
        )
        for cand in candidates:
            if enriched_count >= max_enrich:
                break
            paras = extract_article_paragraphs(cand.get("url", ""))
            old_len = len(cand.get("summary_orig") or "")
            if not paras or sum(len(x) for x in paras) <= max(old_len + 80, 180):
                # Mark checked so we don't repeatedly hammer paywalled/403 URLs
                cand["detail_fetched"] = True
                continue
            seen_ids.add(cand["id"])
            enriched_count += 1
            fetched.append({
                "id": cand["id"],
                "url": cand["url"],
                "title_orig": cand["title_orig"],
                "summary_orig": paras[0][:340],
                "content_orig": "\n\n".join(paras),
                "detail_fetched": True,
                "source": cand["source"],
                "source_lang": cand["source_lang"],
                "category": cand["category"],
                "published_at": cand["published_at"],
                "is_demo": False,
            })

    print(f"[INFO] Fetched/queued {len(fetched)} articles ({len(retry_untranslated)} retries, {enriched_count} detail backfills) from {len(sources)} sources.")

    if fetched:
        translated_new, engine_used = translate_articles(fetched)
    else:
        translated_new, engine_used = [], existing_payload.get("translation_engine", "none")

    all_articles = merge_articles(existing_articles, translated_new)
    if not all_articles and existing_articles:
        # Keep existing demo data if network fetch returned zero items on first run
        all_articles = existing_articles

    if manual_cache:
        applied_manual = apply_manual_cache(all_articles, manual_cache)
        if applied_manual:
            print(f"[INFO] Preserved {applied_manual} manual-agent-batch translation(s) from {TRANSLATIONS_CACHE_PATH.name}.")

    # Ensure every translated article with sufficient text has bullet takeaways
    for art in all_articles:
        if not art.get("content_yue"):
            art["content_yue"] = art.get("summary_yue") or ""
        if not art.get("key_points_yue") and art.get("translation_engine") != "untranslated":
            kps = extract_key_points_from_text(art.get("content_yue", ""), art.get("summary_yue", ""))
            if kps:
                art["key_points_yue"] = kps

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
