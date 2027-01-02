import hashlib
import os
import re
import time
from datetime import date, datetime, timedelta, timezone
import requests
from bs4 import BeautifulSoup
from dotenv import load_dotenv
from google import genai
from google.genai import types
from supabase import create_client

load_dotenv()

SUPABASE_URL = os.environ["SUPABASE_URL"]
SUPABASE_KEY = os.environ["SUPABASE_SERVICE_ROLE_KEY"]
GEMINI_KEY = os.environ["GEMINI_API_KEY"]

supabase = create_client(SUPABASE_URL, SUPABASE_KEY)
ai = genai.Client(api_key=GEMINI_KEY)

HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
        "AppleWebKit/537.36 (KHTML, like Gecko) "
        "Chrome/131.0.0.0 Safari/537.36"
    ),
    "Accept-Language": "uk-UA,uk;q=0.9",
}

TRACKED_ACTS = [
    {"nreg": "2341-14", "short_code": "KKU", "title": "Кримінальний кодекс України", "category": "criminal"},
    {"nreg": "4651-17", "short_code": "KPKU", "title": "Кримінальний процесуальний кодекс України", "category": "criminal"},
    {"nreg": "80731-10", "short_code": "KUPAP", "title": "Кодекс України про адміністративні правопорушення", "category": "general"},
    {"nreg": "2232-12", "short_code": "MIL_DUTY", "title": "Закон про військовий обов'язок і військову службу", "category": "military"},
    {"nreg": "3543-12", "short_code": "MIL_MOB", "title": "Закон про мобілізаційну підготовку та мобілізацію", "category": "military"},
]


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def fetch_print_html(nreg: str) -> str | None:
    url = f"https://zakon.rada.gov.ua/laws/show/{nreg}/print"
    try:
        resp = requests.get(url, headers=HEADERS, timeout=45)
        if resp.status_code != 200 or len(resp.text) < 2000:
            print(f"[skip] {nreg}: HTTP {resp.status_code}, size={len(resp.text)}")
            return None
        resp.encoding = resp.apparent_encoding or "utf-8"
        return resp.text
    except Exception as e:
        print(f"[err] {nreg}: {e}")
        return None


def parse_articles(html: str) -> list[dict]:
    soup = BeautifulSoup(html, "html.parser")
    container = soup.find(id="article") or soup.body or soup
    text = container.get_text("\n", strip=True)
    pattern = re.compile(r"(?=^Стаття\s+(\d+(?:-\d+)?)\.)", re.MULTILINE)
    parts = pattern.split(text)

    articles = []
    for i in range(1, len(parts) - 1, 2):
        art_num = parts[i].strip()
        art_text = parts[i + 1].strip()
        if len(art_text) >= 20:
            articles.append({"article": art_num, "content": art_text})
    return articles


def get_embedding_batch(texts: list[str]) -> tuple[list[list[float] | None], bool]:
    quota_exhausted = False
    results: list[list[float] | None] = [None] * len(texts)

    for attempt in range(1, 6):
        try:
            res = ai.models.embed_content(
                model="gemini-embedding-001",
                contents=[t[:7000] for t in texts],
                config=types.EmbedContentConfig(output_dimensionality=768),
            )
            embeddings = getattr(res, "embeddings", None) or []
            for idx, emb in enumerate(embeddings):
                if idx < len(results):
                    results[idx] = emb.values
            return results, False
        except Exception as e:
            msg = str(e)
            if "429" in msg or "RESOURCE_EXHAUSTED" in msg:
                if "PER_DAY" in msg or "PerDay" in msg or "daily" in msg.lower():
                    quota_exhausted = True
                    break
                wait = min(65, 20 * attempt)
                print(f"  [429] Ліміт запитів/хв (спроба {attempt}/5), чекаю {wait}с...")
                time.sleep(wait)
            else:
                print(f"  [err] batch embedding спроба {attempt}/5: {e}")
                time.sleep(4 * attempt)

    # Поштучний fallback, якщо батч не пройшов через розмір або часткову помилку
    if not quota_exhausted:
        for i, txt in enumerate(texts):
            for attempt in range(1, 4):
                try:
                    res = ai.models.embed_content(
                        model="gemini-embedding-001",
                        contents=txt[:7000],
                        config=types.EmbedContentConfig(output_dimensionality=768),
                    )
                    results[i] = res.embeddings[0].values
                    break
                except Exception as e:
                    msg = str(e)
                    if "429" in msg or "RESOURCE_EXHAUSTED" in msg:
                        if "PER_DAY" in msg or "PerDay" in msg:
                            quota_exhausted = True
                            return results, quota_exhausted
                        time.sleep(30)
                    else:
                        time.sleep(3 * attempt)

    return results, quota_exhausted


def get_existing_articles(edition_id: str) -> set[str]:
    rows = (
        supabase.table("legal_units")
        .select("article")
        .eq("edition_id", edition_id)
        .execute()
    )
    return {str(r["article"]).strip() for r in (rows.data or []) if r.get("article")}


def upsert_source_registry(payload: dict) -> None:
    try:
        supabase.table("source_registry").upsert(payload, on_conflict="nreg").execute()
    except Exception as e:
        print(f"  [warn] source_registry upsert: {e}")


def start_sync_run() -> str | None:
    try:
        res = (
            supabase.table("sync_runs")
            .insert(
                {
                    "source_name": "rada_gov_ua",
                    "started_at": utc_now_iso(),
                    "status": "running",
                    "checked_count": 0,
                    "updated_count": 0,
                    "new_editions_count": 0,
                    "errors_count": 0,
                    "details": {},
                }
            )
            .execute()
        )
        if res.data:
            return res.data[0]["id"]
    except Exception as e:
        print(f"[warn] sync_runs insert: {e}")
    return None


def finish_sync_run(run_id: str | None, stats: dict) -> None:
    if not run_id:
        return
    try:
        supabase.table("sync_runs").update(
            {
                "finished_at": utc_now_iso(),
                "status": stats["status"],
                "checked_count": stats["checked_count"],
                "updated_count": stats["updated_count"],
                "new_editions_count": stats["new_editions_count"],
                "errors_count": stats["errors_count"],
                "details": stats["details"],
            }
        ).eq("id", run_id).execute()
    except Exception as e:
        print(f"[warn] sync_runs update: {e}")


def sync_act(act_cfg: dict, stats: dict) -> bool:
    nreg = act_cfg["nreg"]
    short_code = act_cfg["short_code"]
    now_iso = utc_now_iso()
    stats["checked_count"] += 1

    print(f"Перевіряю {short_code} ({nreg})...")

    act_res = supabase.table("acts").select("id, title, source_url").eq("nreg", nreg).execute()
    if not act_res.data:
        print(f"  [skip] {nreg} ще не додано в таблицю acts.")
        upsert_source_registry(
            {
                "nreg": nreg,
                "title": act_cfg["title"],
                "doc_type": "CODE",
                "category": act_cfg["category"],
                "source_url": f"https://zakon.rada.gov.ua/laws/show/{nreg}",
                "sync_status": "missing",
                "last_checked_at": now_iso,
                "updated_at": now_iso,
            }
        )
        return False

    act_id = act_res.data[0]["id"]
    source_url = act_res.data[0].get("source_url") or f"https://zakon.rada.gov.ua/laws/show/{nreg}"

    ed_res = (
        supabase.table("editions")
        .select("id, valid_from, content_hash")
        .eq("act_id", act_id)
        .is_("valid_to", "null")
        .order("valid_from", desc=True)
        .limit(1)
        .execute()
    )
    prev_edition = ed_res.data[0] if ed_res.data else None

    html = fetch_print_html(nreg)
    if not html:
        stats["errors_count"] += 1
        upsert_source_registry(
            {
                "nreg": nreg,
                "act_id": act_id,
                "title": act_cfg["title"],
                "doc_type": "CODE",
                "category": act_cfg["category"],
                "source_url": source_url,
                "sync_status": "error",
                "last_checked_at": now_iso,
                "last_error": "WAF/HTTP error on print page",
                "updated_at": now_iso,
            }
        )
        return False

    new_hash = hashlib.sha256(html.encode("utf-8")).hexdigest()
    supabase.table("acts").update({"checked_at": now_iso}).eq("id", act_id).execute()

    articles = parse_articles(html)
    if not articles:
        stats["errors_count"] += 1
        upsert_source_registry(
            {
                "nreg": nreg,
                "act_id": act_id,
                "title": act_cfg["title"],
                "doc_type": "CODE",
                "category": act_cfg["category"],
                "source_url": source_url,
                "sync_status": "error",
                "last_checked_at": now_iso,
                "last_error": "Failed to parse articles",
                "updated_at": now_iso,
            }
        )
        return False

    today = date.today()
    today_iso = today.isoformat()
    yesterday_iso = (today - timedelta(days=1)).isoformat()

    has_hash_change = not prev_edition or prev_edition.get("content_hash") != new_hash
    if has_hash_change:
        if prev_edition and prev_edition["valid_from"] != today_iso:
            supabase.table("editions").update({"valid_to": yesterday_iso}).eq("id", prev_edition["id"]).execute()

        new_ed = (
            supabase.table("editions")
            .upsert(
                {
                    "act_id": act_id,
                    "valid_from": today_iso,
                    "valid_to": None,
                    "content_hash": new_hash,
                    "source_url": source_url,
                },
                on_conflict="act_id,valid_from",
            )
            .execute()
        )
        edition_id = new_ed.data[0]["id"]
        stats["new_editions_count"] += 1
    else:
        edition_id = prev_edition["id"]

    existing_arts = get_existing_articles(edition_id)
    pending_articles = [a for a in articles if a["article"].strip() not in existing_arts]

    if not pending_articles:
        print(f"  {short_code} актуальний і повний ({len(existing_arts)}/{len(articles)} статей).")
        upsert_source_registry(
            {
                "nreg": nreg,
                "act_id": act_id,
                "title": act_cfg["title"],
                "doc_type": "CODE",
                "category": act_cfg["category"],
                "source_url": source_url,
                "sync_status": "loaded",
                "has_edition_history": True,
                "units_count": len(existing_arts),
                "last_checked_at": now_iso,
                "last_synced_at": now_iso,
                "last_error": None,
                "updated_at": now_iso,
            }
        )
        return False

    print(f"  Довантажую {short_code}: {len(pending_articles)} з {len(articles)} статей (без ліміту 250).")
    inserted = 0
    quota_exhausted = False
    batch_size = 8

    for i in range(0, len(pending_articles), batch_size):
        batch = pending_articles[i : i + batch_size]
        inputs = [f"{act_cfg['title']}. {a['content']}" for a in batch]
        vectors, quota_exhausted = get_embedding_batch(inputs)

        rows_to_insert = []
        for art, emb in zip(batch, vectors):
            if emb is None:
                continue
            rows_to_insert.append(
                {
                    "edition_id": edition_id,
                    "act_id": act_id,
                    "article": art["article"],
                    "content": art["content"],
                    "embedding": emb,
                }
            )

        if rows_to_insert:
            supabase.table("legal_units").insert(rows_to_insert).execute()
            inserted += len(rows_to_insert)

        if quota_exhausted:
            print("  [!] Вичерпано добову квоту Gemini Embedding API. Прогрес збережено.")
            break
        time.sleep(1.2)

    total_loaded = len(existing_arts) + inserted
    is_complete = total_loaded >= len(articles) and not quota_exhausted
    sync_status = "loaded" if is_complete else "partial"

    stats["updated_count"] += inserted
    if not is_complete:
        stats["errors_count"] += 1

    upsert_source_registry(
        {
            "nreg": nreg,
            "act_id": act_id,
            "title": act_cfg["title"],
            "doc_type": "CODE",
            "category": act_cfg["category"],
            "source_url": source_url,
            "sync_status": sync_status,
            "has_edition_history": True,
            "units_count": total_loaded,
            "last_checked_at": now_iso,
            "last_synced_at": now_iso if inserted > 0 else None,
            "last_error": "Daily embedding quota exhausted" if quota_exhausted else None,
            "updated_at": now_iso,
        }
    )

    if has_hash_change and inserted > 0:
        supabase.table("legal_news").insert(
            {
                "act_id": act_id,
                "title": f"Оновлено редакцію: {act_cfg['title']}",
                "summary": (
                    f"Виявлено зміни у тексті акту ({nreg}). Завантажено редакцію від {today_iso} "
                    f"({total_loaded}/{len(articles)} статей, статус: {sync_status})."
                ),
                "status": "чинний",
                "effective_from": today_iso,
                "category": act_cfg["category"],
                "source_url": source_url,
                "is_read": False,
            }
        ).execute()

    print(f"  {short_code}: додано {inserted}, разом {total_loaded}/{len(articles)} ({sync_status}).")
    return quota_exhausted


def main():
    run_id = start_sync_run()
    stats = {
        "status": "running",
        "checked_count": 0,
        "updated_count": 0,
        "new_editions_count": 0,
        "errors_count": 0,
        "details": {"acts": []},
    }

    quota_hit = False
    for cfg in TRACKED_ACTS:
        if quota_hit:
            break
        quota_hit = sync_act(cfg, stats)
        stats["details"]["acts"].append(cfg["short_code"])
        time.sleep(2)

    if quota_hit:
        stats["status"] = "partial"
    elif stats["errors_count"] > 0 and stats["updated_count"] > 0:
        stats["status"] = "partial"
    elif stats["errors_count"] > 0:
        stats["status"] = "failed"
    else:
        stats["status"] = "success"

    finish_sync_run(run_id, stats)


if __name__ == "__main__":
    main()