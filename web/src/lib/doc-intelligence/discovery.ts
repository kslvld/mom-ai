import { generateJson, getEmbedding } from "@/lib/llm";
import { supabaseAdmin } from "@/lib/supabase";
import { RuntimeProfileSchema, type RuntimeProfile } from "./types";
import {
    findFreshCachedProfile,
    type ClassificationResult,
} from "./classifier";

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
5. Поверни JSON строго за структурою RuntimeProfile:
   slug, title, doc_family, law_branches, purpose, target_authority_type, has_statutory_form,
   governing_acts, structure_schema, requisites_schema, required_inputs, attachments_rules,
   formatting_rules, rejection_risks, uncertainty_notes.`;

/**
 * Повертає RuntimeProfile для будь-якого документа:
 * - бере свіжий кеш із document_profiles, якщо він є й актуальний;
 * - інакше автономно досліджує вимоги через чинну базу законодавства та судової практики.
 */
export async function resolveRuntimeProfile(
    classification: ClassificationResult,
    targetDate?: string
): Promise<{
    profileId: string | null;
    profile: RuntimeProfile;
    fromCache: boolean;
}> {
    const cached = await findFreshCachedProfile(classification.slug);
    if (cached && !cached.isStale) {
        return {
            profileId: cached.profileId,
            profile: cached.profile,
            fromCache: true,
        };
    }

    const effectiveDate = targetDate ?? new Date().toISOString().slice(0, 10);

    // 1. Паралельний пошук у чинному законодавстві за згенерованими запитами
    const uniqueNorms = new Map<number, RetrievedNorm>();
    const queryBatches = await Promise.all(
        classification.search_queries.slice(0, 3).map(async (q) => {
            const embedding = await getEmbedding(q);
            const { data } = await supabaseAdmin.rpc("hybrid_legal_search", {
                query_text: q,
                query_embedding: embedding,
                target_date: effectiveDate,
                filter_short_code: null,
                filter_article: null,
                match_count: 5,
            });
            return (data as RetrievedNorm[]) ?? [];
        })
    );

    for (const batch of queryBatches) {
        for (const norm of batch) {
            uniqueNorms.set(norm.unit_id, norm);
        }
    }

    // 2. Пошук релевантних правових позицій ВС/КСУ/ЄСПЛ
    let courtPositions: RetrievedCourtPos[] = [];
    try {
        const courtEmb = await getEmbedding(
            `${classification.title} ${classification.purpose}`
        );
        const { data: courtData } = await supabaseAdmin.rpc(
            "search_court_positions",
            {
                query_text: classification.title,
                query_embedding: courtEmb,
                filter_court: null,
                include_overruled: false,
                match_count: 4,
            }
        );
        courtPositions = (courtData as RetrievedCourtPos[]) ?? [];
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
        ...rawProfile,
        slug: classification.slug,
        title: classification.title,
        doc_family: classification.doc_family,
        discovered_from_scratch: true,
        last_verified_at: new Date().toISOString(),
    });

    return {
        profileId: cached?.profileId ?? null,
        profile,
        fromCache: false,
    };
}

/**
 * Опціонально кешує успішно перевірений RuntimeProfile у document_profiles,
 * щоб наступного разу не робити дослідження з нуля.
 */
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
                verification_status: "auto_discovered",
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