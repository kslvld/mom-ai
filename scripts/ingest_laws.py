import os
import re
import time
import hashlib
from pathlib import Path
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

LAWS_DIR = Path(__file__).parent / "laws"

ACTS = [
    {
        "file": "constitution.html",
        "nreg": "254к/96-вр",
        "short_code": "CONST",
        "title": "Конституція України",
        "doc_type": "CONSTITUTION",
        "hierarchy_level": 1,
        "category": "general",
        "authority": "Верховна Рада України",
        "url": "https://zakon.rada.gov.ua/laws/show/254%D0%BA/96-%D0%B2%D1%80",
        "valid_from": "2020-01-01",
    },
    {
        "file": "echr.html",
        "nreg": "995_004",
        "short_code": "ECHR",
        "title": "Конвенція про захист прав людини і основоположних свобод (ЄКПЛ)",
        "doc_type": "INTERNATIONAL",
        "hierarchy_level": 2,
        "category": "general",
        "authority": "Рада Європи",
        "url": "https://zakon.rada.gov.ua/laws/show/995_004",
        "valid_from": "1997-09-11",
    },
    {
        "file": "kpku.html",
        "nreg": "4651-17",
        "short_code": "KPKU",
        "title": "Кримінальний процесуальний кодекс України",
        "doc_type": "CODE",
        "hierarchy_level": 3,
        "category": "criminal",
        "authority": "Верховна Рада України",
        "url": "https://zakon.rada.gov.ua/laws/show/4651-17",
        "valid_from": "2026-01-01",
    },
    {
        "file": "cku.html",
        "nreg": "435-15",
        "short_code": "CKU",
        "title": "Цивільний кодекс України",
        "doc_type": "CODE",
        "hierarchy_level": 3,
        "category": "civil",
        "authority": "Верховна Рада України",
        "url": "https://zakon.rada.gov.ua/laws/show/435-15",
        "valid_from": "2026-01-01",
    },
    {
        "file": "cpku.html",
        "nreg": "1618-15",
        "short_code": "CPKU",
        "title": "Цивільний процесуальний кодекс України",
        "doc_type": "CODE",
        "hierarchy_level": 3,
        "category": "civil",
        "authority": "Верховна Рада України",
        "url": "https://zakon.rada.gov.ua/laws/show/1618-15",
        "valid_from": "2026-01-01",
    },
    {
        "file": "kupap.html",
        "nreg": "80731-10",
        "short_code": "KUPAP",
        "title": "Кодекс України про адміністративні правопорушення",
        "doc_type": "CODE",
        "hierarchy_level": 3,
        "category": "general",
        "authority": "Верховна Рада України",
        "url": "https://zakon.rada.gov.ua/laws/show/80731-10",
        "valid_from": "2026-01-01",
    },
    {
        "file": "mil_duty.html",
        "nreg": "2232-12",
        "short_code": "MIL_DUTY",
        "title": "Закон України Про військовий обов'язок і військову службу",
        "doc_type": "LAW",
        "hierarchy_level": 3,
        "category": "military",
        "authority": "Верховна Рада України",
        "url": "https://zakon.rada.gov.ua/laws/show/2232-12",
        "valid_from": "2026-01-01",
    },
    {
        "file": "mil_mob.html",
        "nreg": "3543-12",
        "short_code": "MIL_MOB",
        "title": "Закон України Про мобілізаційну підготовку та мобілізацію",
        "doc_type": "LAW",
        "hierarchy_level": 3,
        "category": "military",
        "authority": "Верховна Рада України",
        "url": "https://zakon.rada.gov.ua/laws/show/3543-12",
        "valid_from": "2026-01-01",
    },
    {
     "file": "kasu.html",
     "nreg": "2747-15",
     "short_code": "KASU",
     "title": "Кодекс адміністративного судочинства України",
     "doc_type": "CODE",
     "hierarchy_level": 3,
     "category": "general",
     "authority": "Верховна Рада України",
     "url": "https://zakon.rada.gov.ua/laws/show/2747-15",
     "valid_from": "2026-01-01",
    },
    {
     "file": "kku.html",
     "nreg": "2341-14",
     "short_code": "KKU",
     "title": "Кримінальний кодекс України",
     "doc_type": "CODE",
     "hierarchy_level": 3,
     "category": "criminal",
     "authority": "Верховна Рада України",
     "url": "https://zakon.rada.gov.ua/laws/show/2341-14",
     "valid_from": "2026-01-01",
    },
]


def parse_articles(html: str) -> list[dict]:
    soup = BeautifulSoup(html, "html.parser")
    container = soup.find(id="article") or soup.body or soup
    text = container.get_text("\n", strip=True)
    pattern = re.compile(
        r"(?=^Стаття\s+(\d+(?:-\d+)?)\.?[\s\n])",
        re.MULTILINE | re.IGNORECASE,
    )
    parts = pattern.split(text)
    articles = []
    for i in range(1, len(parts) - 1, 2):
        art_num = parts[i].strip()
        art_text = parts[i + 1].strip()
        if len(art_text) < 20:
            continue
        articles.append({"article": art_num, "content": art_text})
    return articles


def get_existing_articles(edition_id: str) -> set[str]:
    existing = set()
    page_size = 1000
    offset = 0
    while True:
        res = (
            supabase.table("legal_units")
            .select("article")
            .eq("edition_id", edition_id)
            .range(offset, offset + page_size - 1)
            .execute()
        )
        rows = res.data or []
        for r in rows:
            existing.add(str(r["article"]).strip())
        if len(rows) < page_size:
            break
        offset += page_size
    return existing


def make_batches(articles: list[dict], max_items: int = 8, max_chars: int = 10000) -> list[list[dict]]:
    batches = []
    current = []
    current_chars = 0
    for art in articles:
        text_len = min(len(art["content"]), 7000)
        if current and (len(current) >= max_items or current_chars + text_len > max_chars):
            batches.append(current)
            current = []
            current_chars = 0
        current.append(art)
        current_chars += text_len
    if current:
        batches.append(current)
    return batches


def get_embeddings_batch(texts: list[str]) -> list[list[float]] | None:
    chunks = [t[:7000] for t in texts]
    for attempt in range(1, 9):
        try:
            res = ai.models.embed_content(
                model="gemini-embedding-001",
                contents=chunks,
                config=types.EmbedContentConfig(output_dimensionality=768),
            )
            return [e.values for e in res.embeddings]
        except Exception as e:
            err_str = str(e)
            if "PerDay" in err_str:
                print("\n[!] Вичерпано ДОБОВИЙ ліміт Gemini Embedding API. Зупиняюсь, прогрес збережено.")
                raise RuntimeError("DAILY_QUOTA_EXCEEDED")
            if "429" in err_str or "RESOURCE_EXHAUSTED" in err_str:
                m = re.search(r"retryDelay['\"]?:\s*['\"]?(\d+)s", err_str)
                wait_sec = int(m.group(1)) + 5 if m else (45 if attempt == 1 else 65)
                print(f"  [429] Ліміт токенів/хв (спроба {attempt}/8). Чекаю {wait_sec} сек...")
                time.sleep(wait_sec)
            else:
                wait_sec = 10 * attempt
                print(f"  Помилка API (спроба {attempt}/8): {err_str[:160]}. Чекаю {wait_sec} сек...")
                time.sleep(wait_sec)
    return None


def ingest_act(cfg: dict):
    file_path = LAWS_DIR / cfg["file"]
    if not file_path.exists():
        print(f"[-] Пропускаю {cfg['short_code']} — немає файлу {file_path.name}")
        return

    print(f"\n=== Обробляю: {cfg['title']} ({cfg['short_code']}) ===")
    html = file_path.read_text(encoding="utf-8", errors="ignore")
    content_hash = hashlib.sha256(html.encode("utf-8")).hexdigest()
    articles = parse_articles(html)
    print(f"Знайдено статей у файлі: {len(articles)}")
    if not articles:
        print(f"  УВАГА: не знайдено жодної статті у {cfg['file']}.")
        return

    act_res = (
        supabase.table("acts")
        .upsert(
            {
                "nreg": cfg["nreg"],
                "short_code": cfg["short_code"],
                "title": cfg["title"],
                "doc_type": cfg["doc_type"],
                "hierarchy_level": cfg["hierarchy_level"],
                "category": cfg["category"],
                "authority": cfg["authority"],
                "source_url": cfg["url"],
            },
            on_conflict="nreg",
        )
        .execute()
    )
    act_id = act_res.data[0]["id"]

    ed_res = (
        supabase.table("editions")
        .upsert(
            {
                "act_id": act_id,
                "valid_from": cfg["valid_from"],
                "valid_to": None,
                "content_hash": content_hash,
                "source_url": cfg["url"],
            },
            on_conflict="act_id,valid_from",
        )
        .execute()
    )
    edition_id = ed_res.data[0]["id"]

    existing = get_existing_articles(edition_id)
    missing = [a for a in articles if a["article"] not in existing]
    print(f"Вже в базі: {len(existing)} | Залишилось довантажити: {len(missing)}")

    if not missing:
        print(f"[+] {cfg['short_code']} уже повністю завантажено!")
        return

    batches = make_batches(missing, max_items=8, max_chars=10000)
    for b_idx, batch in enumerate(batches, 1):
        art_nums = f"{batch[0]['article']}–{batch[-1]['article']}"
        print(f"  [Батч {b_idx}/{len(batches)}] ст. {art_nums} ({len(batch)} шт.)...")

        texts = [f"{cfg['title']}. {a['content']}" for a in batch]
        embeddings = get_embeddings_batch(texts)
        if not embeddings or len(embeddings) != len(batch):
            print(f"    Пропускаю батч {art_nums} через помилку API.")
            continue

        rows_to_insert = [
            {
                "edition_id": edition_id,
                "act_id": act_id,
                "article": a["article"],
                "content": a["content"],
                "embedding": emb,
            }
            for a, emb in zip(batch, embeddings)
        ]
        for db_attempt in range(1, 5):
            try:
                supabase.table("legal_units").insert(rows_to_insert).execute()
                break
            except Exception as e:
                print(f"    Помилка запису в Supabase (спроба {db_attempt}/4): {e}")
                if db_attempt == 4:
                    raise
                time.sleep(5 * db_attempt)
        # Пауза, щоб не впиратися в 30 000 токенів/хв
        time.sleep(22)

    print(f"[+] Готово: {cfg['short_code']} довантажено в Supabase.")


def main():
    LAWS_DIR.mkdir(exist_ok=True)
    try:
        for cfg in ACTS:
            ingest_act(cfg)
        print("\nУсі наявні файли з scripts/laws/ успішно оброблено!")
    except RuntimeError as e:
        if "DAILY_QUOTA_EXCEEDED" in str(e):
            print("Перезапусти скрипт після скидання квоти — він продовжить із того ж місця.")
        else:
            raise


if __name__ == "__main__":
    main()