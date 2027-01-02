import {
    checkTemporalValidity,
    isValidIsoDate,
    type TemporalCheckResult,
} from "@/lib/legal-rules";
import type {
    CollectedCourtPosition,
    CollectedLegalNorm,
} from "@/lib/legal-tools";

export type LegalVerificationInput = {
    answer: string;
    norms: CollectedLegalNorm[];
    courtPositions: CollectedCourtPosition[];
    incidentDate?: string | null;
    referenceDate?: string;
    knownCaseSources?: string[];
};

export type LegalVerificationReport = {
    verifiedArticles: string[];
    unverifiedArticles: string[];
    verifiedCourtCases: string[];
    unverifiedCourtCases: string[];
    temporalChecks: Array<{
        article: string;
        actTitle: string;
        check: TemporalCheckResult;
    }>;
    warnings: string[];
    uncertaintyFlags: string[];
};

function extractMentionedArticles(text: string): string[] {
    const matches = new Set<string>();
    const re = /\bст\.?\s*(\d+(?:-\d+)?(?:\s*,\s*\d+(?:-\d+)?)*)/giu;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
        const rawGroup = m[1] ?? "";
        for (const part of rawGroup.split(",")) {
            const cleaned = part.trim();
            if (cleaned) matches.add(cleaned);
        }
    }
    return Array.from(matches);
}

function extractMentionedCaseNumbers(text: string): string[] {
    const matches = new Set<string>();
    const re = /(?:справа|провадження|№)\s*([0-9]{1,4}\/[0-9]{1,6}\/[0-9]{2,4}(?:-[а-яіїєґa-z0-9]+)?)/giu;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
        const cleaned = (m[1] ?? "").trim();
        if (cleaned) matches.add(cleaned);
    }
    return Array.from(matches);
}

function normalizeArticle(value: string): string {
    return value.toLowerCase().replace(/\s+/g, "").replace(/^ст\.?/i, "");
}

export function verifyLegalAnswer(
    input: LegalVerificationInput
): LegalVerificationReport {
    const {
        answer,
        norms,
        courtPositions,
        incidentDate,
        referenceDate,
    } = input;

    const normArticles = new Set(norms.map((n) => normalizeArticle(n.article)));
    const mentionedArticles = extractMentionedArticles(answer);

    const verifiedArticles: string[] = [];
    const unverifiedArticles: string[] = [];

    for (const art of mentionedArticles) {
        const key = normalizeArticle(art);
        if (normArticles.has(key)) {
            verifiedArticles.push(art);
        } else {
            unverifiedArticles.push(art);
        }
    }

    const knownCaseNumbers = new Set(
        courtPositions.map((p) => p.case_number.toLowerCase().trim())
    );
    const mentionedCases = extractMentionedCaseNumbers(answer);

    const verifiedCourtCases: string[] = [];
    const unverifiedCourtCases: string[] = [];

    for (const caseNum of mentionedCases) {
        if (knownCaseNumbers.has(caseNum.toLowerCase().trim())) {
            verifiedCourtCases.push(caseNum);
        } else {
            unverifiedCourtCases.push(caseNum);
        }
    }

    const temporalChecks = norms.map((n) => ({
        article: n.article,
        actTitle: n.act_title,
        check: checkTemporalValidity({
            incidentDate,
            referenceDate,
            validFrom: n.valid_from,
            validTo: n.valid_to,
            actTitle: n.act_title,
            article: n.article,
        }),
    }));

    const warnings: string[] = [];
    const uncertaintyFlags: string[] = [];

    for (const entry of temporalChecks) {
        warnings.push(...entry.check.warnings);
        if (entry.check.needsHistoricalComparison) {
            uncertaintyFlags.push(
                `Потрібне порівняння редакцій ${entry.actTitle}, ст. ${entry.article} на дату події та на поточну дату.`
            );
        }
    }

    for (const pos of courtPositions) {
        if (pos.status && pos.status.toLowerCase() !== "active") {
            warnings.push(
                `Правова позиція у справі № ${pos.case_number} має статус "${pos.status}" — перевірте актуальність.`
            );
        }
    }

    if (unverifiedCourtCases.length > 0) {
        warnings.push(
            `Номери справ у відповіді не підтверджені повернутою вибіркою: ${unverifiedCourtCases.join(", ")}`
        );
    }

    if (isValidIsoDate(incidentDate) && norms.length === 0) {
        uncertaintyFlags.push(
            `Вказано дату події (${incidentDate}), але в доказівці сесії відсутні норми для темпоральної звірки.`
        );
    }

    return {
        verifiedArticles,
        unverifiedArticles,
        verifiedCourtCases,
        unverifiedCourtCases,
        temporalChecks,
        warnings,
        uncertaintyFlags,
    };
}