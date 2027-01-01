import { NextResponse } from "next/server";
import mammoth from "mammoth";
import * as XLSX from "xlsx";
import { supabaseAdmin } from "@/lib/supabase";
import { generateJson, generateText, getEmbedding } from "@/lib/llm";

type DocPassport = {
    doc_type: string;
    doc_date: string | null;
    summary: string;
    participants: string[];
    key_amounts: string[];
    key_facts: string[];
    timeline_events: Array<{
        event_date: string | null;
        event_date_raw: string;
        title: string;
        details: string;
    }>;
};

function chunkText(text: string, maxLen = 1800, overlap = 200): string[] {
    const clean = text.replace(/\r\n/g, "\n").trim();
    if (!clean) return [];
    const chunks: string[] = [];
    let start = 0;
    while (start < clean.length) {
        let end = Math.min(start + maxLen, clean.length);
        if (end < clean.length) {
            const nl = clean.lastIndexOf("\n", end);
            if (nl > start + maxLen * 0.5) end = nl;
        }
        const piece = clean.slice(start, end).trim();
        if (piece.length > 20) chunks.push(piece);
        if (end >= clean.length) break;
        start = Math.max(end - overlap, start + 1);
    }
    return chunks;
}

export async function POST(req: Request) {
    try {
        const form = await req.formData();
        const caseId = String(form.get("caseId") ?? "").trim();
        const file = form.get("file") as File | null;

        if (!caseId || !file) {
            return NextResponse.json({ error: "Потрібні caseId та file" }, { status: 400 });
        }

        const buffer = Buffer.from(await file.arrayBuffer());
        const nameLower = file.name.toLowerCase();
        let extractedText = "";

        if (nameLower.endsWith(".docx")) {
            const result = await mammoth.extractRawText({ buffer });
            extractedText = result.value ?? "";
        } else if (nameLower.endsWith(".xlsx") || nameLower.endsWith(".xls") || nameLower.endsWith(".csv")) {
            const wb = XLSX.read(buffer, { type: "buffer" });
            extractedText = wb.SheetNames.map((sheet) => {
                const csv = XLSX.utils.sheet_to_csv(wb.Sheets[sheet]);
                return `=== Аркуш: ${sheet} ===\n${csv}`;
            }).join("\n\n");
        } else if (nameLower.endsWith(".txt") || nameLower.endsWith(".md")) {
            extractedText = buffer.toString("utf-8");
        } else {
            // PDF або фото/скан — передаємо в Gemini як мультимодальний документ
            extractedText = await generateText(
                "Ти — точний юридичний OCR та аналітик. Витягни весь текст, таблиці, дати, суми, номери договорів, підписи та печатки з документа українською мовою без вигадок.",
                `Файл: ${file.name}. Зроби точне текстове вилучення зі збереженням структури.`
            );
        }

        if (!extractedText.trim()) {
            return NextResponse.json({ error: "Не вдалося витягти текст із файлу" }, { status: 400 });
        }

        // 1. Будуємо паспорт документа + події хронології (швидка модель, економія лімітів)
        const passport = await generateJson<DocPassport>(
            `Ти — юридичний аналітик. Проаналізуй текст документа справи та поверни СТРОГО JSON:
{
  "doc_type": "договір | позов | ухвала | протокол | лист | довідка | інше",
  "doc_date": "YYYY-MM-DD або null",
  "summary": "короткий зміст 2–4 речення",
  "participants": ["ПІБ/назва і роль"],
  "key_amounts": ["сума та за що"],
  "key_facts": ["ключові юридично значущі факти"],
  "timeline_events": [{"event_date": "YYYY-MM-DD або null", "event_date_raw": "як у тексті", "title": "подія", "details": "деталі"}]
}`,
            `Файл: ${file.name}\n\n${extractedText.slice(0, 20000)}`,
            { strong: false }
        );

        // 2. Зберігаємо запис файлу
        const { data: fileRow, error: fileErr } = await supabaseAdmin
            .from("case_files")
            .insert({
                case_id: caseId,
                file_name: file.name,
                mime_type: file.type || "application/octet-stream",
                doc_type: passport.doc_type ?? "інше",
                doc_date: passport.doc_date && /^\d{4}-\d{2}-\d{2}$/.test(passport.doc_date) ? passport.doc_date : null,
                summary: passport.summary ?? "",
                doc_passport: passport,
            })
            .select("id, file_name, doc_type, doc_date, summary")
            .single();

        if (fileErr) throw fileErr;

        // 3. Додаємо події у хронологію справи
        if (Array.isArray(passport.timeline_events) && passport.timeline_events.length > 0) {
            await supabaseAdmin.from("case_timeline").insert(
                passport.timeline_events.slice(0, 15).map((ev) => ({
                    case_id: caseId,
                    file_id: fileRow.id,
                    event_date: ev.event_date && /^\d{4}-\d{2}-\d{2}$/.test(ev.event_date) ? ev.event_date : null,
                    event_date_raw: ev.event_date_raw ?? null,
                    title: ev.title ?? "Подія",
                    details: ev.details ?? null,
                    participants: passport.participants ?? [],
                }))
            );
        }

        // 4. Ріжемо на чанки й зберігаємо в case_file_chunks
        const chunks = chunkText(extractedText).slice(0, 40);
        const chunkRows = [];
        for (let i = 0; i < chunks.length; i++) {
            let embedding: number[] | null = null;
            try {
                embedding = await getEmbedding(chunks[i]);
            } catch {
                embedding = null;
            }
            chunkRows.push({
                case_id: caseId,
                file_id: fileRow.id,
                page_or_section: `Фрагмент ${i + 1}`,
                content: chunks[i],
                ...(embedding ? { embedding } : {}),
            });
        }

        if (chunkRows.length > 0) {
            await supabaseAdmin.from("case_file_chunks").insert(chunkRows);
        }

        return NextResponse.json({
            ok: true,
            file: fileRow,
            chunks_count: chunkRows.length,
        });
    } catch (err: unknown) {
        const message = err instanceof Error ? err.message : "Помилка обробки файлу";
        console.error("Upload error:", err);
        return NextResponse.json({ error: message }, { status: 500 });
    }
}

export async function DELETE(req: Request) {
    try {
        const { searchParams } = new URL(req.url);
        const fileId = searchParams.get("fileId")?.trim();

        if (!fileId) {
            return NextResponse.json({ error: "Не передано fileId" }, { status: 400 });
        }

        const { error: chunksErr } = await supabaseAdmin
            .from("case_file_chunks")
            .delete()
            .eq("file_id", fileId);
        if (chunksErr) throw chunksErr;

        const { error: timelineErr } = await supabaseAdmin
            .from("case_timeline")
            .delete()
            .eq("file_id", fileId);
        if (timelineErr) throw timelineErr;

        const { error: fileErr } = await supabaseAdmin
            .from("case_files")
            .delete()
            .eq("id", fileId);
        if (fileErr) throw fileErr;

        return NextResponse.json({ ok: true });
    } catch (err: unknown) {
        const message = err instanceof Error ? err.message : "Помилка видалення файлу";
        console.error("Delete file error:", err);
        return NextResponse.json({ error: message }, { status: 500 });
    }
}