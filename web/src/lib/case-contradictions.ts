export type EvidenceFragment = {
    sourceName: string;
    page?: number | null;
    text: string;
};

export type ContradictionItem = {
    kind: "amount_mismatch" | "date_spread" | "case_number_mismatch";
    severity: "high" | "medium";
    summary: string;
    values: Array<{ value: string; source: string }>;
};

export type CrossDocumentReport = {
    fragmentsCount: number;
    contradictions: ContradictionItem[];
    hasContradictions: boolean;
};

function normalizeAmount(raw: string): number | null {
    const cleaned = raw
        .replace(/\u00a0/g, " ")
        .replace(/\s+/g, "")
        .replace(",", ".");
    const num = Number(cleaned);
    return Number.isFinite(num) && num > 0 ? num : null;
}

function extractAmounts(text: string): Array<{ raw: string; value: number }> {
    const out: Array<{ raw: string; value: number }> = [];
    const re =
        /\b(\d{1,3}(?:[\s\u00a0]\d{3})*(?:[.,]\d{1,2})?|\d+(?:[.,]\d{1,2})?)\s*(?:грн|uah|євро|eur|usd|\$)/giu;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
        const val = normalizeAmount(m[1] ?? "");
        if (val !== null) {
            out.push({ raw: (m[0] ?? "").replace(/\s+/g, " ").trim(), value: val });
        }
    }
    return out;
}

function extractIsoDates(text: string): string[] {
    const set = new Set<string>();
    const re = /\b(20\d{2}-\d{2}-\d{2}|\d{2}\.\d{2}\.20\d{2})\b/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
        const raw = m[1] ?? "";
        if (raw.includes(".")) {
            const [d, mo, y] = raw.split(".");
            set.add(`${y}-${mo}-${d}`);
        } else {
            set.add(raw);
        }
    }
    return Array.from(set);
}

function extractCaseNumbers(text: string): string[] {
    const set = new Set<string>();
    const re = /\b([0-9]{1,4}\/[0-9]{1,6}\/[0-9]{2,4}(?:-[а-яіїєґa-z0-9]+)?)\b/giu;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
        const val = (m[1] ?? "").trim();
        if (val) set.add(val);
    }
    return Array.from(set);
}

export function detectCrossDocumentContradictions(
    fragments: EvidenceFragment[]
): CrossDocumentReport {
    const contradictions: ContradictionItem[] = [];

    // 1. Розбіжності сум між різними джерелами
    const amountBySource: Array<{ value: number; raw: string; source: string }> = [];
    for (const frag of fragments) {
        const src = frag.page ? `${frag.sourceName}, стор. ${frag.page}` : frag.sourceName;
        for (const amt of extractAmounts(frag.text)) {
            amountBySource.push({ value: amt.value, raw: amt.raw, source: src });
        }
    }

    const distinctAmounts = new Map<number, { raw: string; source: string }[]>();
    for (const entry of amountBySource) {
        const arr = distinctAmounts.get(entry.value) ?? [];
        arr.push({ raw: entry.raw, source: entry.source });
        distinctAmounts.set(entry.value, arr);
    }

    if (distinctAmounts.size > 1) {
        const values = Array.from(distinctAmounts.entries()).map(([val, refs]) => ({
            value: `${val} грн (${refs[0].raw})`,
            source: refs.map((r) => r.source).join("; "),
        }));
        contradictions.push({
            kind: "amount_mismatch",
            severity: "high",
            summary:
                "Виявлено різні суми в матеріалах справи — потрібна звірка первинних документів та розрахунків.",
            values,
        });
    }

    // 2. Розбіжності номерів справ/проваджень
    const caseRefs = new Map<string, string[]>();
    for (const frag of fragments) {
        const src = frag.page ? `${frag.sourceName}, стор. ${frag.page}` : frag.sourceName;
        for (const num of extractCaseNumbers(frag.text)) {
            const arr = caseRefs.get(num) ?? [];
            if (!arr.includes(src)) arr.push(src);
            caseRefs.set(num, arr);
        }
    }

    if (caseRefs.size > 1) {
        contradictions.push({
            kind: "case_number_mismatch",
            severity: "high",
            summary:
                "У різних фрагментах справи зафіксовано неоднакові номери проваджень/справ.",
            values: Array.from(caseRefs.entries()).map(([num, refs]) => ({
                value: num,
                source: refs.join("; "),
            })),
        });
    }

    // 3. Широкий розкид дат (понад 365 днів між мінімальною та максимальною)
    const dateRefs: Array<{ iso: string; source: string }> = [];
    for (const frag of fragments) {
        const src = frag.page ? `${frag.sourceName}, стор. ${frag.page}` : frag.sourceName;
        for (const iso of extractIsoDates(frag.text)) {
            dateRefs.push({ iso, source: src });
        }
    }

    if (dateRefs.length >= 2) {
        const sorted = [...dateRefs].sort((a, b) => a.iso.localeCompare(b.iso));
        const minMs = Date.parse(`${sorted[0].iso}T00:00:00Z`);
        const maxMs = Date.parse(`${sorted[sorted.length - 1].iso}T00:00:00Z`);
        const diffDays = Math.round((maxMs - minMs) / (1000 * 60 * 60 * 24));
        if (Number.isFinite(diffDays) && diffDays > 365) {
            contradictions.push({
                kind: "date_spread",
                severity: "medium",
                summary: `Зафіксовано великий часовий розкид дат у документах (${diffDays} дн.) — перевірте чи це різні епізоди, чи помилка в даті.`,
                values: [
                    { value: sorted[0].iso, source: sorted[0].source },
                    { value: sorted[sorted.length - 1].iso, source: sorted[sorted.length - 1].source },
                ],
            });
        }
    }

    return {
        fragmentsCount: fragments.length,
        contradictions,
        hasContradictions: contradictions.length > 0,
    };
}