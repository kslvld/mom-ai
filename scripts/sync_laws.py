import os
import re
import time
import hashlib
from datetime import date, timedelta
import requests
from bs4 import BeautifulSoup
from dotenv import load_dotenv
from supabase import create_client
from google import genai
from google.genai import types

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

# Список актів для щоденної перевірки (можна розширювати)
TRACKED_ACTS = [
    {"nreg": "2341-14", "short_code": "KKU", "title": "Кримінальний кодекс України", "category": "criminal"},
    {"nreg": "4651-17", "short_code": "KPKU", "title": "Кримінальний процесуальний кодекс України", "category": "criminal"},
    {"nreg": "80731-10", "short_code": "KUPAP", "title": "Кодекс України про адміністративні правопорушення", "category": "general"},
    {"nreg": "2232-12", "short_code": "MIL_DUTY", "title": "Закон про військовий обов'язок і військову службу", "category": "military"},
    {"nreg": "3543-12", "short_code": "MIL_MOB", "title": "Закон про мобілізаційну підготовку та мобілізацію", "category": "military"},
]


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


def get_embedding(text: str) -> list[float] | None:
    for attempt in range(3):
        try:
            res = ai.models.embed_content(
                model="gemini-embedding-001",
                contents=text[:7000],
                config=types.EmbedContentConfig(output_dimensionality=768),
            )
            return res.embeddings[0].values
        except Exception as e:
            print(f"  embedding retry {attempt + 1}: {e}")
            time.sleep(4 * (attempt + 1))
    return None


def sync_act(act_cfg: dict):
    nreg = act_cfg["nreg"]
    print(f"Перевіряю {act_cfg['short_code']} ({nreg})...")

    # Heartbeat + пошук акту в Supabase
    act_res = supabase.table("acts").select("id, title, source_url").eq("nreg", nreg).execute()
    if not act_res.data:
        print(f"  [skip] {nreg} ще не додано в таблицю acts.")
        return

    act_id = act_res.data[0]["id"]
    source_url = act_res.data[0].get("source_url") or f"https://zakon.rada.gov.ua/laws/show/{nreg}"

    # Остання чинна редакція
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
        return

    new_hash = hashlib.sha256(html.encode("utf-8")).hexdigest()
    supabase.table("acts").update({"checked_at": "now()"}).eq("id", act_id).execute()

    if prev_edition and prev_edition.get("content_hash") == new_hash:
        print(f"  Змін немає ({act_cfg['short_code']}).")
        return

    articles = parse_articles(html)
    if not articles:
        print(f"  [warn] Не вдалося розпарсити статті для {nreg}.")
        return

    today = date.today()
    yesterday = (today - timedelta(days=1)).isoformat()
    today_iso = today.isoformat()

    # Закриваємо попередню редакцію
    if prev_edition and prev_edition["valid_from"] != today_iso:
        supabase.table("editions").update({"valid_to": yesterday}).eq("id", prev_edition["id"]).execute()

    # Створюємо нову редакцію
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
    new_edition_id = new_ed.data[0]["id"]

    # Записуємо оновлені статті (із паузою, щоб не зловити 429)
    inserted = 0
    for art in articles[:250]:
        emb = get_embedding(f"{act_cfg['title']}. {art['content']}")
        if not emb:
            continue
        supabase.table("legal_units").insert(
            {
                "edition_id": new_edition_id,
                "act_id": act_id,
                "article": art["article"],
                "content": art["content"],
                "embedding": emb,
            }
        ).execute()
        inserted += 1
        time.sleep(0.5)

    # Додаємо сповіщення у «Новини»
    supabase.table("legal_news").insert(
        {
            "act_id": act_id,
            "title": f"Оновлено редакцію: {act_cfg['title']}",
            "summary": f"Виявлено зміни у тексті акту ({nreg}). Завантажено нову редакцію від {today_iso} ({inserted} статей).",
            "status": "чинний",
            "effective_from": today_iso,
            "category": act_cfg["category"],
            "source_url": source_url,
            "is_read": False,
        }
    ).execute()

    print(f"  Оновлено {act_cfg['short_code']} → {inserted} статей + запис у Новини.")


def main():
    for cfg in TRACKED_ACTS:
        sync_act(cfg)
        time.sleep(2)


if __name__ == "__main__":
    main()