import { generateJson, getEmbedding } from "@/lib/llm";
import { supabaseAdmin } from "@/lib/supabase";
import { RuntimeProfileSchema, type RuntimeProfile } from "./types";
type ClassificationResult = {
    slug: string;
    title: string;
    purpose: string;
    search_queries: string[];
    doc_family: string;
};

type RetrievedNorm = {
    unit_id: number;
    act_id?: number;
    act_title: string;
    short_code: string | null;
    hierarchy_level: number;
    article: string;
    valid_from: string;
    valid_to: string | null;
    content: string;
};

type RetrievedCourtPos = {
    id: number;
    court: string;
    case_number: string;
    decision_date: string | null;
    title: string;
    ratio_decidendi: string;
};

const VALID_BASES = [
    "statutory",
    "authority_rule",
    "office_practice",
    "recommendation",
    "lawyer_template",
    "unknown",
] as const;

const DISCOVERY_PROMPT = `Ти — Document Discovery Engine системи Your Eye (право України).
Твоє завдання — скласти оперативний RuntimeProfile для БУДЬ-ЯКОГО юридичного документа, навіть якщо його ще немає в бібліотеці.

ЖОРСТКІ ПРАВИЛА:
1. Не відмовляйся від документа через відсутність шаблону й не підганяй його під інший тип.
2. Кожну вимогу до структури, реквізитів, додатків, оформлення та ризиків повернення/відмови маркуй чесним полем "basis":
  - "statutory" — прямо передбачено законом у переданих нормах;
  - "authority_rule" — вимога конкретного органу/суду;
  - "office_practice" — загальноприйняті правила діловодства;
  - "recommendation" — професійна рекомендація;
  - "unknown" — достовірно встановити не вдалося.
3. НЕ вигадуй номери статей чи редакції, яких немає у блоці <LEGAL_SOURCES>. Якщо законодавчих вимог у базі бракує — прямо зафіксуй це в масиві "uncertainty_notes".
4. Якщо пряма законодавча форма документа відсутня — став "has_statutory_form": false.
5. Поверни JSON строго з такими ключами для кожного масиву:
  - governing_acts: [{ "title": "назва акта", "relevance": "навіщо потрібен" }]
  - structure_schema: [{ "key": "header", "title": "Назва розділу", "order": 1, "required": true, "basis": "office_practice" }]
  - requisites_schema: [{ "key": "court", "label": "Назва реквізиту", "required": true, "basis": "statutory" }]
  - required_inputs: [{ "key": "court_name", "label": "Яке саме поле або факт потрібен (українською)", "criticality": "mandatory", "reason": "Чому це критично для документа" }]
  - attachments_rules: [{ "title": "Конкретна назва документа-додатка", "category": "mandatory", "basis": "statutory" }]
  - formatting_rules: { "page_size": "A4", "orientation": "portrait", "margins_mm": { "top": 20, "right": 15, "bottom": 20, "left": 30 }, "font_family": "Times New Roman", "font_size_pt": 14, "line_spacing": 1.15, "paragraph_indent_cm": 1.25, "alignment": "justify", "page_numbering": true, "basis": "office_practice" }
  - rejection_risks: [{ "issue": "Можлива помилка", "consequence": "Наслідок (відмова / залишення без руху)", "basis": "recommendation" }]
  - uncertainty_notes: ["Чого бракує в базі"]`;

function normalizeProfileJson(
    raw: Record<string, unknown>
): Record<string, unknown> {
    const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
    const rec = (v: unknown): Record<string, unknown> =>
        v && typeof v === "object" && !Array.isArray(v)
            ? (v as Record<string, unknown>)
            : {};
    const str = (v: unknown, fallback = ""): string =>
        typeof v === "string" ? v : v != null ? String(v) : fallback;
    const basis = (v: unknown, fallback = "recommendation"): string =>
        typeof v === "string" && (VALID_BASES as readonly string[]).includes(v)
            ? v
            : fallback;

    const rawFormatting = rec(raw?.formatting_rules);
    const rawMargins = rec(rawFormatting.margins_mm);

    return {
        ...raw,
        law_branches: arr(raw?.law_branches).map((item) => str(item)).filter(Boolean),
        purpose: str(raw?.purpose, "Підготовка юридичного документа"),
        target_authority_type: str(
            raw?.target_authority_type,
            "орган / установа / особа"
        ),
        has_statutory_form: Boolean(raw?.has_statutory_form),
        uncertainty_notes: arr(raw?.uncertainty_notes)
            .map((item) => str(item))
            .filter(Boolean),
        governing_acts: arr(raw?.governing_acts).map((item, i) => {
            if (typeof item === "string") {
                return { title: item, relevance: "Основний нормативний акт" };
            }
            const o = rec(item);
            return {
                ...o,
                title: str(
                    o.title || o.name || o.act_title || o.act,
                    `Нормативний акт ${i + 1}`
                ),
            };
        }),
        structure_schema: arr(raw?.structure_schema).map((item, i) => {
            if (typeof item === "string") {
                return {
                    key: `section_${i + 1}`,
                    title: item,
                    order: i + 1,
                    required: true,
                    basis: "office_practice",
                };
            }
            const o = rec(item);
            return {
                ...o,
                key: str(o.key || o.id, `section_${i + 1}`),
                title: str(o.title || o.name || o.heading, `Розділ ${i + 1}`),
                order: typeof o.order === "number" ? o.order : i + 1,
                required: typeof o.required === "boolean" ? o.required : true,
                basis: basis(o.basis, "office_practice"),
            };
        }),
        requisites_schema: arr(raw?.requisites_schema).map((item, i) => {
            if (typeof item === "string") {
                return {
                    key: `req_${i + 1}`,
                    label: item,
                    required: true,
                    basis: "recommendation",
                };
            }
            const o = rec(item);
            return {
                ...o,
                key: str(o.key || o.id, `req_${i + 1}`),
                label: str(o.label || o.title || o.name, `Реквізит ${i + 1}`),
                required: typeof o.required === "boolean" ? o.required : true,
                basis: basis(o.basis, "recommendation"),
            };
        }),
        required_inputs: arr(raw?.required_inputs)
            .map((item, i) => {
                if (typeof item === "string") {
                    return {
                        key: `input_${i + 1}`,
                        label: item.trim(),
                        criticality: "mandatory",
                        reason: "Необхідно для коректного складання документа",
                    };
                }
                const o = rec(item);
                const crit = str(o.criticality, "mandatory");
                return {
                    ...o,
                    key: str(o.key || o.id, `input_${i + 1}`),
                    label: str(
                        o.label ||
                        o.title ||
                        o.name ||
                        o.question ||
                        o.field ||
                        o.description ||
                        o.prompt ||
                        o.text ||
                        o.key,
                        ""
                    ).trim(),
                    criticality: ["mandatory", "conditional", "optional"].includes(crit)
                        ? crit
                        : "mandatory",
                    reason: str(
                        o.reason || o.explanation || o.why,
                        "Потрібно для заповнення документа"
                    ),
                };
            })
            .filter((item) => item.label.length > 0),
        attachments_rules: arr(raw?.attachments_rules)
            .map((item) => {
                if (typeof item === "string") {
                    return {
                        title: item.trim(),
                        category: "recommended",
                        basis: "recommendation",
                    };
                }
                const o = rec(item);
                const cat = str(o.category, "recommended");
                return {
                    ...o,
                    title: str(
                        o.title ||
                        o.label ||
                        o.name ||
                        o.document ||
                        o.doc ||
                        o.description ||
                        o.text,
                        ""
                    ).trim(),
                    category: ["mandatory", "recommended", "conditional"].includes(cat)
                        ? cat
                        : "recommended",
                    basis: basis(o.basis, "recommendation"),
                };
            })
            .filter((item) => item.title.length > 0),
        formatting_rules: {
            page_size: "A4",
            orientation:
                rawFormatting.orientation === "landscape" ? "landscape" : "portrait",
            margins_mm: {
                top: typeof rawMargins.top === "number" ? rawMargins.top : 20,
                right: typeof rawMargins.right === "number" ? rawMargins.right : 15,
                bottom: typeof rawMargins.bottom === "number" ? rawMargins.bottom : 20,
                left: typeof rawMargins.left === "number" ? rawMargins.left : 30,
            },
            font_family: str(rawFormatting.font_family, "Times New Roman"),
            font_size_pt:
                typeof rawFormatting.font_size_pt === "number"
                    ? rawFormatting.font_size_pt
                    : 14,
            line_spacing:
                typeof rawFormatting.line_spacing === "number"
                    ? rawFormatting.line_spacing
                    : 1.15,
            paragraph_indent_cm:
                typeof rawFormatting.paragraph_indent_cm === "number"
                    ? rawFormatting.paragraph_indent_cm
                    : 1.25,
            alignment: ["left", "center", "justify"].includes(
                str(rawFormatting.alignment)
            )
                ? str(rawFormatting.alignment)
                : "justify",
            page_numbering:
                typeof rawFormatting.page_numbering === "boolean"
                    ? rawFormatting.page_numbering
                    : true,
            basis: basis(rawFormatting.basis, "office_practice"),
        },
        rejection_risks: arr(raw?.rejection_risks).map((item) => {
            if (typeof item === "string") {
                return {
                    issue: item,
                    consequence: "Можлива відмова або повернення документа",
                    basis: "recommendation",
                };
            }
            const o = rec(item);
            return {
                ...o,
                issue: str(
                    o.issue || o.title || o.risk,
                    "Формальне порушення"
                ),
                consequence: str(
                    o.consequence || o.effect,
                    "Ризик залишення без розгляду"
                ),
                basis: basis(o.basis, "recommendation"),
            };
        }),
    };
}

export async function resolveRuntimeProfile(
    classification: ClassificationResult,
    targetDate?: string
): Promise<{
    profileId: string | null;
    profile: RuntimeProfile;
    fromCache: boolean;
}> {
    const cached = null;

    const effectiveDate = targetDate ?? new Date().toISOString().slice(0, 10);

    const uniqueNorms = new Map<number, RetrievedNorm>();
    const queryBatches = await Promise.all(
        (classification.search_queries ?? []).slice(0, 3).map(async (q) => {
            const embedding = await getEmbedding(q);
            if (embedding.length === 0) return [];
            const { data, error } = await supabaseAdmin.rpc("hybrid_legal_search", {
                query_text: q,
                query_embedding: embedding,
                target_date: effectiveDate,
                filter_short_code: null,
                filter_article: null,
                match_count: 5,
            });
            if (error) {
                console.warn("hybrid_legal_search failed in discovery:", error.message);
                return [];
            }
            return (data as RetrievedNorm[]) ?? [];
        })
    );

    for (const batch of queryBatches) {
        for (const norm of batch) {
            uniqueNorms.set(norm.unit_id, norm);
        }
    }

    let courtPositions: RetrievedCourtPos[] = [];
    try {
        const courtEmb = await getEmbedding(
            `${classification.title} ${classification.purpose}`
        );
        if (courtEmb.length > 0) {
            const { data: courtData, error: courtErr } = await supabaseAdmin.rpc(
                "search_court_positions",
                {
                    query_text: classification.title,
                    query_embedding: courtEmb,
                    filter_court: null,
                    include_overruled: false,
                    match_count: 4,
                }
            );
            if (!courtErr) {
                courtPositions = (courtData as RetrievedCourtPos[]) ?? [];
            }
        }
    } catch {
        courtPositions = [];
    }

    const normList = Array.from(uniqueNorms.values());
    const legalSourcesBlock =
        normList.length > 0
            ? normList
                .map(
                    (n) =>
                        `- [${n.act_title} (${n.short_code ?? "акт"}), ст. ${n.article}, ред. від ${n.valid_from}${n.valid_to ? ` до ${n.valid_to}` : " (чинна)"}]: ${n.content.slice(0, 1500)}`
                )
                .join("\n\n")
            : "У локальній базі не знайдено прямих норм щодо форми цього документа.";

    const courtBlock =
        courtPositions.length > 0
            ? courtPositions
                .map(
                    (c) =>
                        `- [${c.court}, справа ${c.case_number}, ${c.decision_date ?? "дата не вказана"}]: ${c.ratio_decidendi.slice(0, 600)}`
                )
                .join("\n")
            : "Прямої судової практики в локальній базі не знайдено.";

    const userPrompt = `Дата перевірки актуальності: ${effectiveDate}
Класифікація документа:
${JSON.stringify(classification, null, 2)}

<LEGAL_SOURCES>
${legalSourcesBlock}
</LEGAL_SOURCES>

<COURT_PRACTICE>
${courtBlock}
</COURT_PRACTICE>

Сформуй повний RuntimeProfile для цього документа.`;

    const rawProfile = await generateJson<Record<string, unknown>>(
        DISCOVERY_PROMPT,
        userPrompt
    );

    const profile = RuntimeProfileSchema.parse({
        ...normalizeProfileJson(rawProfile),
        slug: classification.slug,
        title: classification.title,
        doc_family: classification.doc_family,
        discovered_from_scratch: true,
        last_verified_at: new Date().toISOString(),
    });

    return {
        profileId: null,
        profile,
        fromCache: false,
    };
}

export async function cacheDiscoveredProfile(
    profile: RuntimeProfile
): Promise<string | null> {
    const { data, error } = await supabaseAdmin
        .from("document_profiles")
        .upsert(
            {
                slug: profile.slug,
                title: profile.title,
                doc_family: profile.doc_family,
                law_branches: profile.law_branches,
                purpose: profile.purpose,
                target_authority_type: profile.target_authority_type,
                has_statutory_form: profile.has_statutory_form,
                governing_acts: profile.governing_acts,
                structure_schema: profile.structure_schema,
                requisites_schema: profile.requisites_schema,
                required_inputs: profile.required_inputs,
                attachments_rules: profile.attachments_rules,
                formatting_rules: profile.formatting_rules,
                rejection_risks: profile.rejection_risks,
                verification_status:
                    profile.governing_acts.length > 0
                        ? "auto_discovered"
                        : "unverified_draft",
                last_verified_at: new Date().toISOString(),
            },
            { onConflict: "slug" }
        )
        .select("id")
        .single();

    if (error) {
        console.error("Failed to cache document profile:", error.message);
        return null;
    }
    return data?.id ?? null;
}