#!/usr/bin/env python3
"""
Archive old monthly news JSON files from `data/archive/YYYY-MM.json` to Google Drive
(uploading both JSON and readable Hong Kong Cantonese Markdown versions) and record
links in `data/gdrive-index.json` so the static website can link directly to them.

Supported auth methods via GitHub Secrets:
  Option A (OAuth Refresh Token — recommended for personal Google Drive):
    - GDRIVE_CLIENT_ID
    - GDRIVE_CLIENT_SECRET
    - GDRIVE_REFRESH_TOKEN
    - GDRIVE_FOLDER_ID
  Option B (Service Account):
    - GDRIVE_SERVICE_ACCOUNT_JSON
    - GDRIVE_FOLDER_ID
"""

from __future__ import annotations

import json
import os
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "data"
ARCHIVE_DIR = DATA_DIR / "archive"
EXPORT_DIR = DATA_DIR / "gdrive-export"
INDEX_PATH = DATA_DIR / "gdrive-index.json"
HK_TZ = timezone(timedelta(hours=8))
SCOPES = ["https://www.googleapis.com/auth/drive.file"]


def load_json(path: Path, default: Any) -> Any:
    if not path.exists():
        return default
    return json.loads(path.read_text(encoding="utf-8"))


def save_json(path: Path, payload: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def build_markdown(month: str, articles: list[dict[str, Any]]) -> str:
    lines = [
        f"# AI・IT 廣東話日報 — {month} 舊聞歸檔",
        "",
        f"- 歸檔時間：{datetime.now(HK_TZ).strftime('%Y-%m-%d %H:%M HKT')}",
        f"- 文章數目：{len(articles)} 篇",
        "",
        "---",
        "",
    ]
    for art in articles:
        lang = art.get("source_lang", "EN")
        cat = art.get("category", "科技")
        src = art.get("source", "未知來源")
        dt = art.get("published_at", "")[:16].replace("T", " ")
        lines.append(f"## {art.get('title_yue') or art.get('title_orig', '')}")
        lines.append(f"- **來源**：{src}（原文語言：`{lang}`）｜**分類**：{cat}｜**日期**：{dt}")
        if art.get("title_orig") and art.get("title_orig") != art.get("title_yue"):
            lines.append(f"- **原文標題**：{art['title_orig']}")
        if art.get("url"):
            lines.append(f"- **連結**：{art['url']}")
        lines.append("")
        lines.append(art.get("content_yue") or art.get("summary_yue") or art.get("summary_orig", ""))
        kps = art.get("key_points_yue") or []
        if kps:
            lines.append("")
            lines.append("**重點速睇：**")
            for kp in kps:
                lines.append(f"- {kp}")
        lines.extend(["", "---", ""])
    return "\n".join(lines)


def get_drive_service() -> Any | None:
    from google.oauth2 import service_account
    from google.oauth2.credentials import Credentials
    from googleapiclient.discovery import build

    client_id = os.getenv("GDRIVE_CLIENT_ID", "").strip()
    client_secret = os.getenv("GDRIVE_CLIENT_SECRET", "").strip()
    refresh_token = os.getenv("GDRIVE_REFRESH_TOKEN", "").strip()
    sa_json = os.getenv("GDRIVE_SERVICE_ACCOUNT_JSON", "").strip()

    if client_id and client_secret and refresh_token:
        creds = Credentials(
            token=None,
            refresh_token=refresh_token,
            token_uri="https://oauth2.googleapis.com/token",
            client_id=client_id,
            client_secret=client_secret,
            scopes=SCOPES,
        )
        return build("drive", "v3", credentials=creds, cache_discovery=False)

    if sa_json:
        info = json.loads(sa_json)
        creds = service_account.Credentials.from_service_account_info(info, scopes=SCOPES)
        return build("drive", "v3", credentials=creds, cache_discovery=False)

    return None


def upsert_file(service: Any, folder_id: str, filename: str, local_path: Path, mime_type: str) -> dict[str, Any]:
    from googleapiclient.http import MediaFileUpload

    escaped = filename.replace("'", "\\'")
    query = f"name = '{escaped}' and '{folder_id}' in parents and trashed = false"
    existing = (
        service.files()
        .list(q=query, fields="files(id, name, webViewLink)", pageSize=5)
        .execute()
        .get("files", [])
    )
    media = MediaFileUpload(str(local_path), mimetype=mime_type, resumable=False)

    if existing:
        file_id = existing[0]["id"]
        updated = (
            service.files()
            .update(fileId=file_id, media_body=media, fields="id, name, webViewLink")
            .execute()
        )
        return updated

    metadata = {"name": filename, "parents": [folder_id]}
    return (
        service.files()
        .create(body=metadata, media_body=media, fields="id, name, webViewLink")
        .execute()
    )


def main() -> int:
    ARCHIVE_DIR.mkdir(parents=True, exist_ok=True)
    month_files = sorted(ARCHIVE_DIR.glob("*.json"))
    if not month_files:
        print("[INFO] No archive files found under data/archive/. Nothing to export.")
        return 0

    folder_id = os.getenv("GDRIVE_FOLDER_ID", "").strip()
    prune_repo = os.getenv("PRUNE_ARCHIVED_LOCAL", "false").strip().lower() == "true"
    keep_months_in_repo = int(os.getenv("KEEP_LOCAL_MONTHS", "3"))
    cutoff_ym = (datetime.now(HK_TZ) - timedelta(days=30 * keep_months_in_repo)).strftime("%Y-%m")

    service = None
    if folder_id:
        try:
            service = get_drive_service()
        except Exception as exc:
            print(f"[ERROR] Failed to initialize Google Drive client: {exc}", file=sys.stderr)
            return 1

    if not folder_id or not service:
        print(
            "[INFO] Google Drive secrets not configured yet. "
            "Generating local export bundles under data/gdrive-export/ only."
        )

    index_data = load_json(INDEX_PATH, {"updated_at": "", "folder_id": "", "files": []})
    existing_by_month = {entry["month"]: entry for entry in index_data.get("files", [])}

    EXPORT_DIR.mkdir(parents=True, exist_ok=True)
    for mpath in month_files:
        payload = load_json(mpath, {})
        month = payload.get("month", mpath.stem)
        articles = payload.get("articles", [])
        if not articles:
            continue

        md_path = EXPORT_DIR / f"AI-IT-Cantonese-News-{month}.md"
        md_path.write_text(build_markdown(month, articles), encoding="utf-8")

        json_name = f"AI-IT-Cantonese-News-{month}.json"
        md_name = f"AI-IT-Cantonese-News-{month}.md"

        if service and folder_id:
            uploaded_json = upsert_file(service, folder_id, json_name, mpath, "application/json")
            uploaded_md = upsert_file(service, folder_id, md_name, md_path, "text/markdown")
            existing_by_month[month] = {
                "month": month,
                "count": len(articles),
                "archived_at": datetime.now(HK_TZ).isoformat(),
                "json_file_id": uploaded_json.get("id", ""),
                "json_url": uploaded_json.get("webViewLink", ""),
                "md_file_id": uploaded_md.get("id", ""),
                "md_url": uploaded_md.get("webViewLink", ""),
                "status": "synced",
            }
            print(f"[INFO] Synced {month} ({len(articles)} articles) to Google Drive.")

            if prune_repo and month < cutoff_ym:
                mpath.unlink(missing_ok=True)
                print(f"[INFO] Pruned local archive {mpath.name} after Drive backup.")
        else:
            existing_by_month.setdefault(
                month,
                {
                    "month": month,
                    "count": len(articles),
                    "archived_at": datetime.now(HK_TZ).isoformat(),
                    "json_file_id": "",
                    "json_url": "",
                    "md_file_id": "",
                    "md_url": "",
                    "status": "local_only",
                },
            )

    save_json(
        INDEX_PATH,
        {
            "updated_at": datetime.now(HK_TZ).isoformat(),
            "folder_id": folder_id,
            "files": sorted(existing_by_month.values(), key=lambda x: x["month"], reverse=True),
        },
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
