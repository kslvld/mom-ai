import {
    AttachmentPlanSchema,
    type AttachmentPlan,
    type RuntimeProfile,
} from "./types";

type SimpleFile = {
    file_name: string;
    doc_type?: string | null;
    summary?: string | null;
};

function findMatchingFile(
    ruleTitle: string,
    files: SimpleFile[]
): SimpleFile | undefined {
    const normalizedTitle = ruleTitle.toLowerCase();
    const tokens = normalizedTitle
        .split(/[^а-яіїєґa-z0-9]+/)
        .filter((t) => t.length >= 3);

    if (tokens.length === 0) return undefined;

    return files.find((f) => {
        const haystack =
            `${f.file_name} ${f.doc_type ?? ""} ${f.summary ?? ""}`.toLowerCase();
        const matches = tokens.filter((tok) => haystack.includes(tok));
        return matches.length >= Math.min(2, tokens.length);
    });
}

/**
 * Формує 4 окремі списки додатків:
 * - mandatory: обов'язкові за законом/вимогами органу
 * - recommended: докази, які варто долучити
 * - missing: чого ще немає у завантажених матеріалах справи (пріоритетно обов'язкові, потім рекомендовані)
 * - conditional: потрібні лише за певних обставин
 */
export function buildAttachmentPlan(
    profile: RuntimeProfile,
    availableFiles: SimpleFile[] = []
): AttachmentPlan {
    const mandatory: Array<ReturnType<typeof toEntry>> = [];
    const recommended: Array<ReturnType<typeof toEntry>> = [];
    const missing: Array<ReturnType<typeof toEntry>> = [];
    const conditional: Array<ReturnType<typeof toEntry>> = [];
    const seenMissing = new Set<string>();

    for (const rule of profile.attachments_rules) {
        const matched = findMatchingFile(rule.title, availableFiles);
        const entry = toEntry(rule, matched?.file_name ?? null);

        if (rule.category === "mandatory") {
            mandatory.push(entry);
            if (!matched && !seenMissing.has(rule.title.toLowerCase())) {
                seenMissing.add(rule.title.toLowerCase());
                missing.push(entry);
            }
        } else if (rule.category === "recommended") {
            recommended.push(entry);
            if (!matched && !seenMissing.has(rule.title.toLowerCase())) {
                seenMissing.add(rule.title.toLowerCase());
                missing.push({
                    ...entry,
                    notes: [entry.notes, "рекомендований доказ"].filter(Boolean).join("; "),
                });
            }
        } else {
            conditional.push(entry);
        }
    }

    return AttachmentPlanSchema.parse({
        mandatory,
        recommended,
        missing,
        conditional,
    });
}

function toEntry(
    rule: RuntimeProfile["attachments_rules"][number],
    existingFileName: string | null
) {
    const notes = [rule.certification_note, rule.copies_note, rule.condition]
        .filter(Boolean)
        .join("; ");

    return {
        title: rule.title,
        reason:
            rule.basis === "statutory"
                ? "Пряма вимога законодавства"
                : rule.basis === "authority_rule"
                    ? "Вимога органу/суду"
                    : rule.basis === "office_practice"
                        ? "Правила діловодства"
                        : "Рекомендований доказ",
        source_ref: rule.source_ref ?? null,
        existing_file_name: existingFileName,
        notes: notes || null,
    };
}