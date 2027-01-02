export type SearchScopeStatus = "found" | "none_found_in_scope" | "not_run";

export type CriticalReviewInput = {
    answer: string;
    normsCount: number;
    courtPositionsCount: number;
    externalSourcesCount: number;
    caseFilesCount: number;
    hasIncidentDate: boolean;
    usedFallback: boolean;
    toolTraceNames: string[];
};

export type CriticalReviewReport = {
    searchStatus: {
        legislation: SearchScopeStatus;
        courtPractice: SearchScopeStatus;
        externalSources: SearchScopeStatus;
        caseFiles: SearchScopeStatus;
    };
    counterArgumentCheck: {
        status: "checked_in_text" | "missing_counter_perspective";
        note: string;
    };
    numericClaims: string[];
    uncertaintyNotes: string[];
    shouldFlagUncertainty: boolean;
};

function extractNumericClaims(text: string): string[] {
    const matches = new Set<string>();
    const re =
        /\b\d[\d\s\u00a0]*(?:[.,]\d+)?\s*(?:грн|uah|євро|eur|usd|\$|міс\.?|місяц(?:ів|я)?|дн(?:ів|я)?|рок(?:ів|и)?|%)/giu;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
        const val = (m[0] ?? "").replace(/\s+/g, " ").trim();
        if (val) matches.add(val);
        if (matches.size >= 12) break;
    }
    return Array.from(matches);
}

function hasCounterArgumentFraming(text: string): boolean {
    return /(контраргумент|позиці[яі]\s+опонент|альтернативн[а-яіїєґ\s]{0,25}позиц|ризик[иах]?|слабк[а-яіїєґ\s]{0,20}місц|винят[а-яіїєґ\s]{0,20}з\s+правил|колізі[яї])/iu.test(
        text
    );
}

export function runCriticalReview(
    input: CriticalReviewInput
): CriticalReviewReport {
    const usedTools = new Set(input.toolTraceNames);

    const legislationStatus: SearchScopeStatus =
        input.normsCount > 0
            ? "found"
            : usedTools.has("search_legislation") || usedTools.has("traverse_relations")
                ? "none_found_in_scope"
                : "not_run";

    const courtStatus: SearchScopeStatus =
        input.courtPositionsCount > 0
            ? "found"
            : usedTools.has("search_court_practice")
                ? "none_found_in_scope"
                : "not_run";

    const externalStatus: SearchScopeStatus =
        input.externalSourcesCount > 0
            ? "found"
            : usedTools.has("fetch_external_official_source")
                ? "none_found_in_scope"
                : "not_run";

    const caseStatus: SearchScopeStatus =
        input.caseFilesCount > 0
            ? "found"
            : usedTools.has("search_case_files")
                ? "none_found_in_scope"
                : "not_run";

    const numericClaims = extractNumericClaims(input.answer);
    const counterOk = hasCounterArgumentFraming(input.answer);
    const uncertaintyNotes: string[] = [];

    if (legislationStatus === "none_found_in_scope" && externalStatus !== "found") {
        uncertaintyNotes.push(
            "У локальній вибірці норм не знайдено, а зовнішня перевірка офіційних джерел не підтвердила текст — відсутність знайденої норми не дорівнює її неіснуванню."
        );
    }

    if (courtStatus === "none_found_in_scope") {
        uncertaintyNotes.push(
            "Релевантна судова практика в поточній вибірці не знайдена (потрібна ручна звірка в ЄДРСР/Реєстрі правових позицій)."
        );
    }

    if (numericClaims.length > 0 && legislationStatus === "not_run") {
        uncertaintyNotes.push(
            "У відповіді є числові/строкові показники без попередньої перевірки норм через інструменти пошуку."
        );
    }

    if (input.hasIncidentDate && legislationStatus === "not_run") {
        uncertaintyNotes.push(
            "Зазначено дату події, але темпоральний пошук редакції норми не запускався."
        );
    }

    if (input.usedFallback) {
        uncertaintyNotes.push(
            "Відповідь сформовано з використанням резервної моделі (fallback) — рекомендована додаткова перевірка."
        );
    }

    return {
        searchStatus: {
            legislation: legislationStatus,
            courtPractice: courtStatus,
            externalSources: externalStatus,
            caseFiles: caseStatus,
        },
        counterArgumentCheck: {
            status: counterOk ? "checked_in_text" : "missing_counter_perspective",
            note: counterOk
                ? "У відповіді зафіксовано альтернативну позицію, ризики або винятки."
                : "Не виявлено явного розбору контраргументів/ризиків (відсутність знайденого заперечення не означає його відсутність).",
        },
        numericClaims,
        uncertaintyNotes,
        shouldFlagUncertainty: uncertaintyNotes.length > 0,
    };
}