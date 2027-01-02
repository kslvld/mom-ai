export type RequestComplexity = "simple" | "standard" | "complex";

export type RequestBudgetInput = {
    message: string;
    hasCaseId: boolean;
    caseFilesCount: number;
    attachmentsCount: number;
    hasIncidentDate: boolean;
    hasContradictions: boolean;
    historyLength: number;
};

export type RequestBudget = {
    complexity: RequestComplexity;
    maxIterations: number;
    deadlineMs: number;
    useStrongModel: boolean;
    runCritiquePass: boolean;
    reasons: string[];
};

const COMPLEX_LEGAL_RE =
    /(апеляці|касаці|позов|відзив|клопотан|договір|аудит|суперечност|хронологі|колізі|редакці|пом'якшен|зворотн[а-яіїєґ\s]{0,15}ді[яї]|перспектив|доказ|процесуальн|строк[а-яіїєґ\s]{0,15}оскаржен)/iu;

export function computeRequestBudget(
    input: RequestBudgetInput
): RequestBudget {
    const reasons: string[] = [];
    let score = 0;

    if (input.hasCaseId) {
        score += 2;
        reasons.push("контекст справи");
    }
    if (input.caseFilesCount >= 5) {
        score += 2;
        reasons.push(`великий пакет файлів (${input.caseFilesCount})`);
    } else if (input.caseFilesCount > 0) {
        score += 1;
        reasons.push(`файли справи (${input.caseFilesCount})`);
    }
    if (input.attachmentsCount > 0) {
        score += 2;
        reasons.push(`вкладення (${input.attachmentsCount})`);
    }
    if (input.hasIncidentDate) {
        score += 1;
        reasons.push("дата події (перевірка редакції)");
    }
    if (input.hasContradictions) {
        score += 2;
        reasons.push("виявлені суперечності");
    }
    if (input.message.length >= 280 || COMPLEX_LEGAL_RE.test(input.message)) {
        score += 2;
        reasons.push("складна правова фабула");
    }
    if (input.historyLength >= 10) {
        score += 1;
        reasons.push("довга історія діалогу");
    }

    if (score >= 5) {
        return {
            complexity: "complex",
            maxIterations: 6,
            deadlineMs: 45_000,
            useStrongModel: true,
            runCritiquePass: true,
            reasons,
        };
    }

    if (score >= 2) {
        return {
            complexity: "standard",
            maxIterations: 4,
            deadlineMs: 25_000,
            useStrongModel: true,
            runCritiquePass: false,
            reasons,
        };
    }

    return {
        complexity: "simple",
        maxIterations: 2,
        deadlineMs: 12_000,
        useStrongModel: false,
        runCritiquePass: false,
        reasons: reasons.length > 0 ? reasons : ["короткий запит без контексту справи"],
    };
}