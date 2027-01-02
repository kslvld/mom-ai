import { z } from "zod";
import { generateJson } from "@/lib/llm";
import { supabaseAdmin } from "@/lib/supabase";
import {
    DocFamilySchema,
    RuntimeProfileSchema,
    type RuntimeProfile,
} from "./types";

export const ClassificationResultSchema = z.object({
    is_document_request: z.boolean(),
    slug: z.string(),
    title: z.string(),
    doc_family: DocFamilySchema,
    law_branches: z.array(z.string()).default([]),
    target_authority_type: z.string(),
    purpose: z.string(),
    search_queries: z.array(z.string()).min(1).max(4),
    likely_short_codes: z.array(z.string()).default([]),
    is_new_or_nonstandard: z.boolean().default(false),
});
export type ClassificationResult = z.infer<typeof ClassificationResultSchema>;

const CLASSIFIER_PROMPT = `Ти — класифікатор юридичних документів системи Your Eye (право України).
Проаналізуй запит адвоката й поверни JSON строго за схемою:
{
  "is_document_request": boolean,
  "slug": "snake_case_latynkoyu_napr_civil_debt_claim",
  "title": "Точна назва документа українською",
  "doc_family": "процесуальний" | "договір" | "звернення" | "військовий" | "претензія" | "адвокатський_запит" | "інше",
  "law_branches": ["галузь права"],
  "target_authority_type": "суд / орган влади / командування / контрагент / інше",
  "purpose": "коротке юридичне призначення документа",
  "search_queries": ["1-4 точних запити для пошуку вимог до форми, змісту, реквізитів, додатків і строків у законодавстві України"],
  "likely_short_codes": ["CONST", "ECHR", "KKU", "KPKU", "CKU", "CPKU", "KUPAP", "MIL_DUTY", "MIL_MOB"],
  "is_new_or_nonstandard": boolean
}
Не обмежуйся типовими документами. Якщо документ рідкісний або нестандартний — коректно класифікуй його й сформуй точні search_queries для пошуку норм у базі.`;

function sanitizeSlug(rawSlug: string, fallbackTitle: string): string {
    const base = (rawSlug || fallbackTitle || "legal_document")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "_")
        .replace(/^_+|_+$/g, "");
    return base || "legal_document";
}

export async function classifyDocumentRequest(
    userRequest: string,
    caseSummary?: string
): Promise<ClassificationResult> {
    const prompt = [
        `Запит адвоката:\n${userRequest}`,
        caseSummary ? `\nКонтекст справи:\n${caseSummary}` : "",
    ].join("");

    const raw = await generateJson<Record<string, unknown>>(CLASSIFIER_PROMPT, prompt);
    return ClassificationResultSchema.parse({
        ...raw,
        slug: sanitizeSlug(
            typeof raw?.slug === "string" ? raw.slug : "",
            typeof raw?.title === "string" ? raw.title : "legal_document"
        ),
    });
}

/**
 * Шукає кешований профіль у document_profiles і перевіряє, чи не з'явилися
 * новіші редакції в таблиці editions після last_verified_at.
 */
export async function findFreshCachedProfile(slug: string): Promise<{
    profileId: string;
    profile: RuntimeProfile;
    isStale: boolean;
} | null> {
    const cleanSlug = sanitizeSlug(slug, "legal_document");
    const { data, error } = await supabaseAdmin
        .from("document_profiles")
        .select("*")
        .eq("slug", cleanSlug)
        .maybeSingle();

    if (error || !data) return null;

    const governingActs = Array.isArray(data.governing_acts)
        ? (data.governing_acts as Array<{ act_id?: number | string | null }>)
        : [];

    let isStale = !data.last_verified_at;
    const actIds = governingActs
        .map((a) => Number(a.act_id))
        .filter((n) => Number.isFinite(n));

    if (actIds.length > 0 && data.last_verified_at) {
        const lastVerifiedDate = String(data.last_verified_at).slice(0, 10);
        const { data: newerEditions, error: edErr } = await supabaseAdmin
            .from("editions")
            .select("id")
            .in("act_id", actIds)
            .gt("valid_from", lastVerifiedDate)
            .limit(1);

        if (!edErr && newerEditions && newerEditions.length > 0) {
            isStale = true;
        }
    }

    const parsed = RuntimeProfileSchema.parse({
        slug: cleanSlug,
        title: data.title,
        doc_family: data.doc_family,
        law_branches: data.law_branches ?? [],
        purpose: data.purpose,
        target_authority_type: data.target_authority_type,
        has_statutory_form: Boolean(data.has_statutory_form),
        governing_acts: data.governing_acts ?? [],
        structure_schema: data.structure_schema ?? [],
        requisites_schema: data.requisites_schema ?? [],
        required_inputs: data.required_inputs ?? [],
        attachments_rules: data.attachments_rules ?? [],
        formatting_rules: data.formatting_rules ?? undefined,
        rejection_risks: data.rejection_risks ?? [],
        uncertainty_notes: [],
        discovered_from_scratch: false,
        last_verified_at: data.last_verified_at,
    });

    return { profileId: data.id, profile: parsed, isStale };
}