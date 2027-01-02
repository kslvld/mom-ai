import { supabaseAdmin } from "@/lib/supabase";

export type UserMemoryEntry = {
    memory_key: string;
    memory_value: Record<string, unknown>;
    updated_by: string;
    updated_at?: string;
};

export type LawyerMemoryProfile = {
    style?: string;
    tone?: string;
    citationFormat?: string;
    preferences: Record<string, unknown>;
    rawEntries: UserMemoryEntry[];
};

const DEFAULT_SCOPE = "default";

const SENSITIVE_CASE_FACT_KEYS = new Set([
    "incident_date",
    "case_number",
    "amounts",
    "parties",
    "charges",
    "qualification",
    "evidence_verdict",
    "contradictions",
]);

export async function loadLawyerMemory(
    scope: string = DEFAULT_SCOPE
): Promise<LawyerMemoryProfile> {
    const { data, error } = await supabaseAdmin
        .from("user_memory")
        .select("memory_key, memory_value, updated_by, updated_at")
        .eq("scope", scope)
        .limit(50);

    if (error) {
        console.warn("[user-memory] Не вдалося прочитати пам'ять адвоката:", error.message);
        return { preferences: {}, rawEntries: [] };
    }

    const entries = ((data ?? []) as Array<{
        memory_key: string;
        memory_value: unknown;
        updated_by: string;
        updated_at?: string;
    }>).map((row) => ({
        memory_key: row.memory_key,
        memory_value:
            row.memory_value && typeof row.memory_value === "object"
                ? (row.memory_value as Record<string, unknown>)
                : {},
        updated_by: row.updated_by,
        updated_at: row.updated_at,
    }));

    const preferences: Record<string, unknown> = {};
    for (const item of entries) {
        preferences[item.memory_key] = item.memory_value;
    }

    const styleObj = preferences["document_style"] as Record<string, unknown> | undefined;
    const citeObj = preferences["preferred_citations"] as Record<string, unknown> | undefined;

    return {
        style: typeof styleObj?.style === "string" ? styleObj.style : undefined,
        tone: typeof styleObj?.tone === "string" ? styleObj.tone : undefined,
        citationFormat:
            typeof citeObj?.format === "string" ? citeObj.format : undefined,
        preferences,
        rawEntries: entries,
    };
}

export function formatLawyerMemoryPromptBlock(profile: LawyerMemoryProfile): string {
    if (profile.rawEntries.length === 0) return "";

    const compact = profile.rawEntries
        .slice(0, 15)
        .map((e) => `- ${e.memory_key}: ${JSON.stringify(e.memory_value).slice(0, 300)}`)
        .join("\n");

    return `\n\n<LAWYER_USER_MEMORY>
Примітка: це лише вподобання та стиль роботи адвоката. Вони НЕ мають пріоритету над фактами справи, чинним законом або перевіреними доказами.
${compact}
</LAWYER_USER_MEMORY>`;
}

export async function saveLawyerPreference(params: {
    scope?: string;
    memoryKey: string;
    memoryValue: Record<string, unknown>;
    updatedBy?: "lawyer" | "agent_confirmed";
}): Promise<{ ok: boolean; reason?: string }> {
    const scope = params.scope ?? DEFAULT_SCOPE;
    const key = params.memoryKey.trim();

    if (!key) {
        return { ok: false, reason: "Порожній ключ пам'яті" };
    }

    // Гігієна запису: факти справи не повинні потрапляти в загальний профіль користувача
    if (SENSITIVE_CASE_FACT_KEYS.has(key.toLowerCase())) {
        return {
            ok: false,
            reason: `Ключ "${key}" стосується фактів справи й має зберігатися лише в картці справи з підтвердженням адвоката.`,
        };
    }

    const { error } = await supabaseAdmin.from("user_memory").upsert(
        {
            scope,
            memory_key: key,
            memory_value: params.memoryValue,
            updated_by: params.updatedBy ?? "lawyer",
            updated_at: new Date().toISOString(),
        },
        { onConflict: "scope,memory_key" }
    );

    if (error) {
        console.error("[user-memory] Помилка збереження:", error.message);
        return { ok: false, reason: error.message };
    }

    return { ok: true };
}