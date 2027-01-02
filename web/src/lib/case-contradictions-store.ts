import { supabaseAdmin } from "@/lib/supabase";
import type { ContradictionItem } from "@/lib/case-contradictions";

export async function syncCaseContradictions(params: {
    caseId: string;
    items: ContradictionItem[];
}): Promise<{ inserted: number; skipped: number }> {
    const { caseId, items } = params;
    if (!caseId || items.length === 0) {
        return { inserted: 0, skipped: 0 };
    }

    const { data: existingRows } = await supabaseAdmin
        .from("case_contradictions")
        .select("topic, source_a, value_a, source_b, value_b")
        .eq("case_id", caseId)
        .limit(200);

    const existingKeys = new Set(
        ((existingRows ?? []) as Array<{
            topic?: string | null;
            source_a?: string | null;
            value_a?: string | null;
            source_b?: string | null;
            value_b?: string | null;
        }>).map(
            (r) =>
                `${r.topic ?? ""}|${r.source_a ?? ""}|${r.value_a ?? ""}|${r.source_b ?? ""}|${r.value_b ?? ""}`
        )
    );

    let inserted = 0;
    let skipped = 0;

    for (const item of items) {
        const first = item.values[0];
        const second = item.values[1];
        if (!first || !second) {
            skipped += 1;
            continue;
        }

        const topic = item.kind;
        const sourceA = first.source;
        const valueA = first.value;
        const sourceB = second.source;
        const valueB = second.value;
        const key = `${topic}|${sourceA}|${valueA}|${sourceB}|${valueB}`;

        if (existingKeys.has(key)) {
            skipped += 1;
            continue;
        }

        const { error } = await supabaseAdmin.from("case_contradictions").insert({
            case_id: caseId,
            topic,
            source_a: sourceA,
            value_a: valueA,
            source_b: sourceB,
            value_b: valueB,
            source_a_locator: sourceA,
            source_b_locator: sourceB,
            severity: item.severity,
            verification_status: "unverified",
        });

        if (!error) {
            existingKeys.add(key);
            inserted += 1;
        } else {
            skipped += 1;
        }
    }

    return { inserted, skipped };
}