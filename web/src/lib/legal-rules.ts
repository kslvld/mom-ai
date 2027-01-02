export type TemporalCheckInput = {
    incidentDate?: string | null;
    referenceDate?: string;
    validFrom: string;
    validTo: string | null;
    actTitle: string;
    article: string;
};

export type TemporalCheckResult = {
    isActiveOnReference: boolean;
    isActiveOnIncident: boolean | null;
    hasExpiration: boolean;
    needsHistoricalComparison: boolean;
    warnings: string[];
};

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isValidIsoDate(value?: string | null): value is string {
    return typeof value === "string" && ISO_DATE_RE.test(value);
}

export function checkTemporalValidity(
    input: TemporalCheckInput
): TemporalCheckResult {
    const referenceDate = isValidIsoDate(input.referenceDate)
        ? input.referenceDate
        : new Date().toISOString().slice(0, 10);

    const hasExpiration = Boolean(input.validTo && isValidIsoDate(input.validTo));
    const isActiveOnReference =
        input.validFrom <= referenceDate &&
        (!hasExpiration || referenceDate <= (input.validTo as string));

    let isActiveOnIncident: boolean | null = null;
    let needsHistoricalComparison = false;
    const warnings: string[] = [];

    if (isValidIsoDate(input.incidentDate)) {
        const incidentDate = input.incidentDate;
        isActiveOnIncident =
            input.validFrom <= incidentDate &&
            (!hasExpiration || incidentDate <= (input.validTo as string));

        if (incidentDate.slice(0, 4) !== referenceDate.slice(0, 4)) {
            needsHistoricalComparison = true;
        }

        if (!isActiveOnIncident) {
            warnings.push(
                `Редакція ${input.actTitle}, ст. ${input.article} (з ${input.validFrom}${input.validTo ? ` до ${input.validTo}` : ""}) не діяла на дату події ${incidentDate}.`
            );
        }
    }

    if (!isActiveOnReference) {
        warnings.push(
            `Редакція ${input.actTitle}, ст. ${input.article} не є чинною станом на ${referenceDate}.`
        );
    } else if (hasExpiration) {
        warnings.push(
            `Для ${input.actTitle}, ст. ${input.article} зафіксовано обмежений строк дії (valid_to: ${input.validTo}) — потрібна перевірка актуальної редакції.`
        );
    }

    return {
        isActiveOnReference,
        isActiveOnIncident,
        hasExpiration,
        needsHistoricalComparison,
        warnings,
    };
}

export function addCalendarDaysIso(startDateIso: string, days: number): string | null {
    if (!isValidIsoDate(startDateIso) || !Number.isFinite(days)) return null;
    const [y, m, d] = startDateIso.split("-").map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    dt.setUTCDate(dt.getUTCDate() + Math.trunc(days));
    return dt.toISOString().slice(0, 10);
}