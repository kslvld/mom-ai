import os
import re
import time
import hashlib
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

# Конфіг кодексу (потім просто додаватимеш інші сюди)
ACT_CONFIG = {
    "nreg": "2341-14",
    "short_code": "KKU",
    "title": "Кримінальний кодекс України",
    "doc_type": "CODE",
    "hierarchy_level": 3,
    "category": "criminal",
    "authority": "Верховна Рада України",
    "url": "https://zakon.rada.gov.ua/laws/show/2341-14/print",
    "valid_from": "2026-01-01",
}


def parse_articles(html: str) -> list[dict]:
    soup = BeautifulSoup(html, "html.parser")
    container = soup.find(id="article") or soup.body or soup
    text = container.get_text("\n", strip=True)

    # Розбиваємо строго за заголовками "Стаття X." (включно з "Стаття 111-1.")
    pattern = re.compile(r"(?=^Стаття\s+(\d+(?:-\d+)?)\.)", re.MULTILINE)
    parts = pattern.split(text)

    articles = []
    for i in range(1, len(parts) - 1, 2):
        art_num = parts[i].strip()
        art_text = parts[i + 1].strip()
        if len(art_text) < 20:
            continue
        articles.append({"article": art_num, "content": art_text})

    print(f"Знайдено статей: {len(articles)}")
    return articles


def get_embedding(text: str) -> list[float] | None:
    chunk = text[:7000]
    for attempt in range(3):
        try:
            res = ai.models.embed_content(
                model="gemini-embedding-001",
                contents=chunk,
                config=types.EmbedContentConfig(output_dimensionality=768),
            )
            return res.embeddings[0].values
        except Exception as e:
            print(f"Помилка ембеддингу (спроба {attempt + 1}): {e}")
            time.sleep(5 * (attempt + 1))
    return None


def main():
    with open("kku.html", "r", encoding="utf-8") as f:
        html = f.read()

    content_hash = hashlib.sha256(html.encode("utf-8")).hexdigest()
    articles = parse_articles(html)

    if not articles:
        raise RuntimeError("Не вдалося розпарсити жодної статті.")

    # 1. Додаємо або знаходимо акт
    act_res = (
        supabase.table("acts")
        .upsert(
            {
                "nreg": ACT_CONFIG["nreg"],
                "short_code": ACT_CONFIG["short_code"],
                "title": ACT_CONFIG["title"],
                "doc_type": ACT_CONFIG["doc_type"],
                "hierarchy_level": ACT_CONFIG["hierarchy_level"],
                "category": ACT_CONFIG["category"],
                "authority": ACT_CONFIG["authority"],
                "source_url": ACT_CONFIG["url"],
            },
            on_conflict="nreg",
        )
        .execute()
    )
    act_id = act_res.data[0]["id"]

    # 2. Додаємо редакцію
    ed_res = (
        supabase.table("editions")
        .upsert(
            {
                "act_id": act_id,
                "valid_from": ACT_CONFIG["valid_from"],
                "valid_to": None,
                "content_hash": content_hash,
                "source_url": ACT_CONFIG["url"],
            },
            on_conflict="act_id,valid_from",
        )
        .execute()
    )
    edition_id = ed_res.data[0]["id"]

    # 3. Заливка статей з паузами (щоб не впіймати 429)
    for idx, art in enumerate(articles, 1):
        print(f"[{idx}/{len(articles)}] Обробляю ст. {art['article']} ККУ...")
        embedding = get_embedding(f"{ACT_CONFIG['title']}. {art['content']}")
        if embedding is None:
            print(f"  Пропускаю ст. {art['article']} через помилку API.")
            continue

        supabase.table("legal_units").insert(
            {
                "edition_id": edition_id,
                "act_id": act_id,
                "article": art["article"],
                "content": art["content"],
                "embedding": embedding,
            }
        ).execute()

        time.sleep(0.7)

    print("Готово! КК України завантажено в Supabase.")


if __name__ == "__main__":
    main()