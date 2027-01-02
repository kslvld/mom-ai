import { Type, type FunctionDeclaration } from "@google/genai";
import { supabaseAdmin } from "@/lib/supabase";
import { getEmbedding } from "@/lib/llm";
import {
    getCachedExternalSource,
    recordExternalSourceCheck,
} from "@/lib/source-registry";

export type CollectedLegalNorm = {
    unit_id: number;
    act_title: string;
    short_code: string | null;
    doc_type: string;
    hierarchy_level: number;
    article: string;
    valid_from: string;
    valid_to: string | null;
    content: string;
    source_url: string | null;
};

export type CollectedCourtPosition = {
    id: number;
    court: string;
    case_number: string;
    decision_date: string | null;
    title: string;
    ratio_decidendi: string;
    status: string;
    source_url: string | null;
};

export type SessionEvidence = {
    norms: Map<number, CollectedLegalNorm>;
    courtPositions: Map<number, CollectedCourtPosition>;
    caseSources: Set<string>;
    externalSources: Array<{
        url: string;
        title: string;
        excerpt: string;
        fetchedAt?: string;
        fromCache?: boolean;
    }>;
};

export function createSessionEvidence(): SessionEvidence {
    return {
        norms: new Map(),
        courtPositions: new Map(),
        caseSources: new Set(),
        externalSources: [],
    };
}

const ALLOWED_OFFICIAL_HOSTS = new Set([
    "zakon.rada.gov.ua",
    "court.gov.ua",
    "supreme.court.gov.ua",
    "ccu.gov.ua",
    "reyestr.court.gov.ua",
    "hudoc.echr.coe.int",
]);

function stripHtmlToText(html: string): string {
    return html
        .replace(/<script[\s\S]*?<\/script>/gi, " ")
        .replace(/<style[\s\S]*?<\/style>/gi, " ")
        .replace(/<[^>]+>/g, " ")
        .replace(/&nbsp;/g, " ")
        .replace(/&amp;/g, "&")
        .replace(/&quot;/g, '"')
        .replace(/\s+/g, " ")
        .trim();
}

export const LEGAL_TOOL_DECLARATIONS: FunctionDeclaration[] = [
    {
        name: "search_legislation",
        description:
            "Гібридний темпоральний пошук норм законодавства України в Supabase (Конституція, ЄКПЛ, КК, КПК, ЦК, ЦПК, КУпАП, військові закони та інші акти в базі). Можна шукати як за змістом, так і за конкретним кодексом/статтею та датою події (для дії закону в часі).",
        parameters: {
            type: Type.OBJECT,
            properties: {
                query: {
                    type: Type.STRING,
                    description: "Точний юридичний пошуковий запит українською мовою",
                },
                short_code: {
                    type: Type.STRING,
                    description:
                        "Необов'язково. Код акту: CONST, ECHR, KKU, KPKU, CKU, CPKU, KUPAP, MIL_DUTY, MIL_MOB",
                },
                article: {
                    type: Type.STRING,
                    description: "Необов'язково. Номер статті, наприклад '185' або '111-1'",
                },
                target_date: {
                    type: Type.STRING,
                    description:
                        "Необов'язково. Дата у форматі YYYY-MM-DD для пошуку історичної редакції (інакше береться сьогоднішня дата)",
                },
                match_count: {
                    type: Type.NUMBER,
                    description: "Кількість норм (за замовчуванням 6, максимум 10)",
                },
            },
            required: ["query"],
        },
    },
    {
        name: "traverse_relations",
        description:
            "Обхід графа юридичних зв'язків (таблиця relations) для знайдених статей: зміни, скасування, спеціальні норми (lex specialis), рішення КСУ про неконституційність, перехресні посилання.",
        parameters: {
            type: Type.OBJECT,
            properties: {
                unit_ids: {
                    type: Type.ARRAY,
                    items: { type: Type.NUMBER },
                    description: "Масив unit_id статей, для яких треба знайти пов'язані норми",
                },
            },
            required: ["unit_ids"],
        },
    },
    {
        name: "search_court_practice",
        description:
            "Пошук актуальних правових позицій (ratio decidendi) Верховного Суду, КСУ та ЄСПЛ у базі court_positions.",
        parameters: {
            type: Type.OBJECT,
            properties: {
                query: {
                    type: Type.STRING,
                    description: "Опис правової проблеми або теза для пошуку судової практики",
                },
                court: {
                    type: Type.STRING,
                    description:
                        "Необов'язково: VS_VP, VS_KKS, VS_KCS, VS_KHS, VS_KAS, KSU, ECHR",
                },
                include_overruled: {
                    type: Type.BOOLEAN,
                    description: "Чи включати позиції, від яких ВС уже відступив (за замовчуванням false)",
                },
            },
            required: ["query"],
        },
    },
    {
        name: "search_case_files",
        description:
            "Пошук фактів, дат, хронології та суперечностей у завантажених документах поточної справи (підтримує 50+ файлів).",
        parameters: {
            type: Type.OBJECT,
            properties: {
                query: {
                    type: Type.STRING,
                    description: "Що саме шукати в матеріалах справи",
                },
            },
            required: ["query"],
        },
    },
    {
        name: "update_case_memory",
        description:
            "Зберігає нові важливі факти, учасників, ключові дати або робочі гіпотези в довготривалу пам'ять поточної справи. Гіпотези та спірні дані позначає як такі, що потребують підтвердження адвоката.",
        parameters: {
            type: Type.OBJECT,
            properties: {
                key_facts: {
                    type: Type.ARRAY,
                    items: { type: Type.STRING },
                    description: "Нові встановлені факти у справі",
                },
                hypotheses: {
                    type: Type.ARRAY,
                    items: { type: Type.STRING },
                    description: "Робочі гіпотези / непідтверджені висновки (потребують підтвердження адвоката)",
                },
                participants: {
                    type: Type.ARRAY,
                    items: { type: Type.STRING },
                    description: "Учасники справи та їхні ролі",
                },
                incident_date: {
                    type: Type.STRING,
                    description: "Ключова дата події у форматі YYYY-MM-DD",
                },
            },
        },
    },
    {
        name: "fetch_external_official_source",
        description:
            "Читає офіційну вебсторінку з білого списку (zakon.rada.gov.ua, court.gov.ua, supreme.court.gov.ua, ccu.gov.ua, reyestr.court.gov.ua, hudoc.echr.coe.int), якщо в локальній базі бракує акту або потрібна перевірка актуальності.",
        parameters: {
            type: Type.OBJECT,
            properties: {
                url: {
                    type: Type.STRING,
                    description: "Повний HTTPS-URL офіційного джерела",
                },
            },
            required: ["url"],
        },
    },
];

export async function executeLegalTool(
    name: string,
    args: Record<string, unknown>,
    context: { caseId?: string | null; evidence: SessionEvidence }
): Promise<Record<string, unknown>> {
    const { caseId, evidence } = context;

    if (name === "search_legislation") {
        const query = String(args.query ?? "").trim();
        if (!query) return { results: [], note: "Порожній запит" };

        const today = new Date().toISOString().slice(0, 10);
        const targetDate =
            typeof args.target_date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(args.target_date)
                ? args.target_date
                : today;
        const shortCode = typeof args.short_code === "string" ? args.short_code : null;
        const article = typeof args.article === "string" ? args.article : null;
        const matchCount = Math.min(Math.max(Number(args.match_count ?? 6), 1), 10);

        const embedding = await getEmbedding(query);
        const { data, error } = await supabaseAdmin.rpc("hybrid_legal_search", {
            query_text: query,
            query_embedding: embedding,
            target_date: targetDate,
            filter_short_code: shortCode,
            filter_article: article,
            match_count: matchCount,
        });

        if (error) return { error: error.message };

        let rows = (data as CollectedLegalNorm[]) ?? [];

        if (rows.length === 0 && (shortCode || article)) {
            const fallback = await supabaseAdmin.rpc("hybrid_legal_search", {
                query_text: query,
                query_embedding: embedding,
                target_date: targetDate,
                filter_short_code: null,
                filter_article: null,
                match_count: 5,
            });
            rows = (fallback.data as CollectedLegalNorm[]) ?? [];
        }

        for (const r of rows) {
            evidence.norms.set(r.unit_id, r);
        }

        return {
            target_date: targetDate,
            count: rows.length,
            results: rows.map((r) => ({
                unit_id: r.unit_id,
                act_title: r.act_title,
                short_code: r.short_code,
                hierarchy_level: r.hierarchy_level,
                article: r.article,
                valid_from: r.valid_from,
                valid_to: r.valid_to,
                content: r.content.slice(0, 2500),
            })),
        };
    }

    if (name === "traverse_relations") {
        const unitIds = Array.isArray(args.unit_ids)
            ? args.unit_ids.map(Number).filter((n) => Number.isFinite(n))
            : [];
        if (unitIds.length === 0) return { relations: [] };

        const { data, error } = await supabaseAdmin.rpc("get_related_norms", {
            p_unit_ids: unitIds,
        });
        if (error) return { error: error.message };

        const rows = (data ?? []) as Array<{
            source_unit_id: number;
            relation_type: string;
            direction: string;
            note: string | null;
            related_unit_id: number;
            act_title: string;
            short_code: string | null;
            article: string;
            content: string;
            valid_from: string;
            valid_to: string | null;
            source_url: string | null;
        }>;

        for (const r of rows) {
            evidence.norms.set(r.related_unit_id, {
                unit_id: r.related_unit_id,
                act_title: r.act_title,
                short_code: r.short_code,
                doc_type: "RELATED",
                hierarchy_level: 3,
                article: r.article,
                valid_from: r.valid_from,
                valid_to: r.valid_to,
                content: r.content,
                source_url: r.source_url,
            });
        }

        return { count: rows.length, relations: rows };
    }

    if (name === "search_court_practice") {
        const query = String(args.query ?? "").trim();
        if (!query) return { positions: [] };

        const embedding = await getEmbedding(query);
        const { data, error } = await supabaseAdmin.rpc("search_court_positions", {
            query_text: query,
            query_embedding: embedding,
            filter_court: typeof args.court === "string" ? args.court : null,
            include_overruled: Boolean(args.include_overruled ?? false),
            match_count: 6,
        });

        if (error) return { error: error.message };

        const rows = (data as CollectedCourtPosition[]) ?? [];
        for (const p of rows) {
            evidence.courtPositions.set(p.id, p);
        }

        return { count: rows.length, positions: rows };
    }

    if (name === "search_case_files") {
        if (!caseId) {
            return {
                results: [],
                note: "Цей чат не прив'язаний до конкретної справи (case_id відсутній).",
            };
        }

        const query = String(args.query ?? "").trim();
        const keywords = Array.from(
            new Set(
                query
                    .toLowerCase()
                    .split(/[^а-яіїєґa-z0-9-]+/i)
                    .map((w) => w.replace(/[%_,()]/g, "").trim())
                    .filter((w) => w.length >= 3)
            )
        ).slice(0, 4);

        const [{ data: files }, { data: timeline }, { data: contradictions }] =
            await Promise.all([
                supabaseAdmin
                    .from("case_files")
                    .select("id, file_name, doc_type, doc_date, summary, doc_passport")
                    .eq("case_id", caseId)
                    .limit(80),
                supabaseAdmin
                    .from("case_timeline")
                    .select("event_date, event_date_raw, title, details")
                    .eq("case_id", caseId)
                    .order("event_date", { ascending: true })
                    .limit(50),
                supabaseAdmin
                    .from("case_contradictions")
                    .select("topic, description, severity, status")
                    .eq("case_id", caseId)
                    .limit(30),
            ]);

        const chunkQuery = supabaseAdmin
            .from("case_file_chunks")
            .select("file_id, page_or_section, content")
            .eq("case_id", caseId);

        const { data: rawChunks } =
            keywords.length > 0
                ? await chunkQuery
                    .or(keywords.map((k) => `content.ilike.%${k}%`).join(","))
                    .limit(16)
                : await chunkQuery.limit(12);

        const fileMap = new Map<string, string>();
        for (const f of files ?? []) {
            evidence.caseSources.add(f.file_name);
            fileMap.set(f.id, f.file_name);
        }

        const matchingChunks = (rawChunks ?? []).map((c) => ({
            ...c,
            source_file: fileMap.get(c.file_id) ?? "невідомий файл",
            file_name: fileMap.get(c.file_id) ?? "невідомий файл",
        }));

        return {
            files_count: (files ?? []).length,
            files: files ?? [],
            matching_chunks: matchingChunks,
            timeline: timeline ?? [],
            contradictions: contradictions ?? [],
        };
    }

    if (name === "update_case_memory") {
        if (!caseId) {
            return { updated: false, note: "Чат не прив'язаний до справи." };
        }

        const { data: existing } = await supabaseAdmin
            .from("cases")
            .select("case_memory, incident_date")
            .eq("id", caseId)
            .single();

        const prevMemory = (existing?.case_memory ?? {}) as Record<string, unknown>;
        const prevPending = (prevMemory.pending_confirmation ?? {}) as Record<string, unknown>;

        const newHypotheses = Array.isArray(args.hypotheses)
            ? args.hypotheses.map(String).filter(Boolean)
            : [];

        const mergedMemory = {
            ...prevMemory,
            ...(Array.isArray(args.key_facts)
                ? {
                    key_facts: Array.from(
                        new Set([
                            ...((prevMemory.key_facts as string[]) ?? []),
                            ...args.key_facts.map(String),
                        ])
                    ),
                }
                : {}),
            ...(Array.isArray(args.participants)
                ? {
                    participants: Array.from(
                        new Set([
                            ...((prevMemory.participants as string[]) ?? []),
                            ...args.participants.map(String),
                        ])
                    ),
                }
                : {}),
            pending_confirmation: {
                ...prevPending,
                hypotheses: Array.from(
                    new Set([
                        ...((prevPending.hypotheses as string[]) ?? []),
                        ...newHypotheses,
                    ])
                ),
            },
            updated_at: new Date().toISOString(),
        };

        const updatePayload: Record<string, unknown> = { case_memory: mergedMemory };
        if (
            typeof args.incident_date === "string" &&
            /^\d{4}-\d{2}-\d{2}$/.test(args.incident_date) &&
            !existing?.incident_date
        ) {
            updatePayload.incident_date = args.incident_date;
        }

        const { error } = await supabaseAdmin
            .from("cases")
            .update(updatePayload)
            .eq("id", caseId);

        if (error) return { updated: false, error: error.message };
        return {
            updated: true,
            requires_lawyer_confirmation: newHypotheses.length > 0,
            case_memory: mergedMemory,
        };
    }

    if (name === "fetch_external_official_source") {
        const rawUrl = String(args.url ?? "").trim();
        let parsed: URL;
        try {
            parsed = new URL(rawUrl);
        } catch {
            return { error: "Некоректний URL" };
        }

        if (parsed.protocol !== "https:" || !ALLOWED_OFFICIAL_HOSTS.has(parsed.hostname)) {
            return {
                error:
                    "Дозволено лише HTTPS-сторінки з офіційного білого списку (zakon.rada.gov.ua, court.gov.ua, supreme.court.gov.ua, ccu.gov.ua, reyestr.court.gov.ua, hudoc.echr.coe.int).",
            };
        }

        const normalizedUrl = parsed.toString();
        const cached = getCachedExternalSource(normalizedUrl);
        if (cached) {
            evidence.externalSources.push({
                url: cached.url,
                title: cached.title,
                excerpt: cached.excerpt,
                fetchedAt: cached.fetchedAt,
                fromCache: true,
            });
            return {
                url: cached.url,
                title: cached.title,
                excerpt: cached.excerpt,
                fetched_at: cached.fetchedAt,
                from_cache: true,
            };
        }

        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 8000);
        try {
            const resp = await fetch(normalizedUrl, {
                signal: controller.signal,
                headers: { "User-Agent": "YourEyeLegalAgent/1.0" },
            });
            if (!resp.ok) {
                await recordExternalSourceCheck({
                    url: normalizedUrl,
                    host: parsed.hostname,
                    title: parsed.hostname,
                    excerpt: "",
                    status: "error",
                    errorMessage: `HTTP ${resp.status}`,
                });
                return { error: `HTTP ${resp.status} при запиті до ${parsed.hostname}` };
            }
            const html = await resp.text();
            const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
            const title = titleMatch
                ? stripHtmlToText(titleMatch[1]).slice(0, 200)
                : parsed.hostname;
            const excerpt = stripHtmlToText(html).slice(0, 4000);

            const recorded = await recordExternalSourceCheck({
                url: normalizedUrl,
                host: parsed.hostname,
                title,
                excerpt,
                status: "ok",
            });

            evidence.externalSources.push({
                url: recorded.url,
                title: recorded.title,
                excerpt: recorded.excerpt,
                fetchedAt: recorded.fetchedAt,
                fromCache: false,
            });
            return {
                url: recorded.url,
                title: recorded.title,
                excerpt: recorded.excerpt,
                fetched_at: recorded.fetchedAt,
                from_cache: false,
            };
        } catch (err) {
            const msg =
                err instanceof Error ? err.message : "Не вдалося отримати офіційну сторінку";
            await recordExternalSourceCheck({
                url: normalizedUrl,
                host: parsed.hostname,
                title: parsed.hostname,
                excerpt: "",
                status: "error",
                errorMessage: msg,
            });
            return { error: msg };
        } finally {
            clearTimeout(timer);
        }
    }

    return { error: `Невідомий інструмент: ${name}` };
}