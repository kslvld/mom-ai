import { generateJson } from "@/lib/llm";
import { supabaseAdmin } from "@/lib/supabase";
import {
    AuditReportSchema,
    type AuditFinding,
    type AuditReport,
    type DocumentContent,
    type KnownFact,
    type RuntimeProfile,
} from "./types";

function flattenDocumentText(content: DocumentContent): string {
    return [
        ...content.header_lines,
        content.title,
        content.subtitle ?? "",
        ...content.sections.flatMap((s) => [s.heading ?? "", ...s.paragraphs]),
        ...content.claims,
        ...content.attachments_list,
        content.signature_block.date_place ?? "",
        content.signature_block.role_label,
        content.signature_block.name,
    ]
        .filter(Boolean)
        .join("\n");
}

/**
 * C. Фактична перевірка (детермінований код, 0 токенів)
 */
function runFactualCheck(
    content: DocumentContent,
    knownData: Record<string, KnownFact>
): AuditReport {
    const findings: AuditFinding[] = [];
    const fullText = flattenDocumentText(content);

    // 1. Залишені маркери [ЗАПОВНИТИ]
    const placeholders = content.placeholders_remaining ?? [];
    for (const ph of placeholders) {
        findings.push({
            severity: "warning",
            before: ph,
            after: null,
            reason: "У документі залишилося незаповнене поле — потрібні дані від адвоката.",
            requires_lawyer_decision: true,
        });
    }

    // 2. Перевірка, чи всі ключові дати/суми, наведені в тексті, підтверджуються в knownData
    const knownBlob = Object.values(knownData)
        .map((k) => k.value)
        .join(" ")
        .toLowerCase();

    const datesInText = Array.from(
        new Set(fullText.match(/\b\d{2}\.\d{2}\.\d{4}\b/g) ?? [])
    );
    for (const d of datesInText) {
        if (knownBlob && !knownBlob.includes(d)) {
            findings.push({
                severity: "warning",
                before: d,
                after: null,
                reason: `Дата ${d} згадується в тексті, але не знайдена напряму у підтверджених фактах (known_data). Перевірте першоджерело.`,
                requires_lawyer_decision: true,
            });
        }
    }

    return AuditReportSchema.parse({
        level: "factual",
        passed: !findings.some((f) => f.severity === "error" || f.severity === "critical"),
        findings,
    });
}

/**
 * B. Процесуальна перевірка (детермінований код + правила профілю)
 */
function runProceduralCheck(
    content: DocumentContent,
    profile: RuntimeProfile
): AuditReport {
    const findings: AuditFinding[] = [];
    const fullText = flattenDocumentText(content).toLowerCase();

    if (content.header_lines.length === 0) {
        findings.push({
            severity: "error",
            reason: "Відсутня шапка документа (адресат / учасники / реквізити).",
            requires_lawyer_decision: false,
        });
    }

    // Перевірка обов'язкових реквізитів профілю
    for (const req of profile.requisites_schema) {
        if (!req.required) continue;
        const tokens = req.label
            .toLowerCase()
            .split(/[^а-яіїєґa-z0-9]+/)
            .filter((t) => t.length >= 4);
        const present =
            tokens.length === 0 || tokens.some((t) => fullText.includes(t));
        if (!present) {
            findings.push({
                severity: req.basis === "statutory" ? "warning" : "info",
                reason: `Можливо відсутній реквізит: "${req.label}"${req.consequence_if_missing ? ` (ризик: ${req.consequence_if_missing})` : ""
                    }.`,
                source_ref: req.source_ref ?? null,
                requires_lawyer_decision: true,
            });
        }
    }

    // Перевірка обов'язкових додатків
    const hasMandatoryAttachments = profile.attachments_rules.some(
        (a) => a.category === "mandatory"
    );
    if (hasMandatoryAttachments && content.attachments_list.length === 0) {
        findings.push({
            severity: "error",
            reason: "Профіль вимагає обов'язкових додатків, але блок «Додатки» порожній.",
            requires_lawyer_decision: true,
        });
    }

    return AuditReportSchema.parse({
        level: "procedural",
        passed: !findings.some((f) => f.severity === "error" || f.severity === "critical"),
        findings,
    });
}

/**
 * E. Перевірка оформлення (детермінований код)
 */
function runFormattingCheck(
    content: DocumentContent,
    profile: RuntimeProfile
): AuditReport {
    const findings: AuditFinding[] = [];
    const rules = profile.formatting_rules;

    if (!content.title.trim()) {
        findings.push({
            severity: "error",
            reason: "Не вказано назву документа.",
            requires_lawyer_decision: false,
        });
    }

    if (content.sections.length === 0) {
        findings.push({
            severity: "error",
            reason: "Документ не містить жодного текстового розділу.",
            requires_lawyer_decision: false,
        });
    }

    if (!content.signature_block?.role_label || !content.signature_block?.name) {
        findings.push({
            severity: "warning",
            reason: "Блок підпису заповнений не повністю.",
            requires_lawyer_decision: true,
        });
    }

    if (rules.font_size_pt < 10 || rules.font_size_pt > 16) {
        findings.push({
            severity: "warning",
            reason: `Нетиповий розмір шрифту: ${rules.font_size_pt} pt (рекомендується 12–14 pt).`,
            requires_lawyer_decision: false,
        });
    }

    return AuditReportSchema.parse({
        level: "formatting",
        passed: !findings.some((f) => f.severity === "error" || f.severity === "critical"),
        findings,
    });
}

const LEGAL_AUDIT_PROMPT = `Ти — Legal Validator системи Your Eye (право України).
Перевір підготовлений документ на юридичні помилки:
1. Чи відповідають згадані статті/норми переданому <GOVERNING_ACTS>.
2. Чи немає вигаданих судових рішень або скасованих норм.
3. Чи узгоджені вимоги (claims) із фактами та обраним способом захисту.
Поверни JSON строго виду:
{
  "findings": [
    {
      "severity": "info" | "warning" | "error" | "critical",
      "before": "фрагмент тексту або null",
      "after": "запропоноване виправлення або null",
      "reason": "чітке пояснення",
      "source_ref": "Акт/стаття або null",
      "requires_lawyer_decision": boolean
    }
  ]
}`;

/**
 * A. Юридична перевірка (звірка статей у legal_units + 1 LLM-прохід)
 */
async function runLegalCheck(
    content: DocumentContent,
    profile: RuntimeProfile
): Promise<AuditReport> {
    const fullText = flattenDocumentText(content);
    const findings: AuditFinding[] = [];

    // 1. Детермінована перевірка згаданих статей у локальній базі legal_units
    const mentionedArticles = Array.from(
        new Set(
            Array.from(fullText.matchAll(/ст(?:атт[яією]|)\.?\s*(\d+(?:-\d+)?)/gi)).map(
                (m) => m[1]
            )
        )
    ).slice(0, 15);

    if (mentionedArticles.length > 0) {
        const { data: existingRows } = await supabaseAdmin
            .from("legal_units")
            .select("article")
            .in("article", mentionedArticles);

        const foundSet = new Set(
            (existingRows ?? []).map((r: { article: string }) => String(r.article))
        );

        for (const art of mentionedArticles) {
            if (!foundSet.has(art)) {
                findings.push({
                    severity: "warning",
                    before: `ст. ${art}`,
                    after: null,
                    reason: `Посилання на ст. ${art} не знайдено у локальній базі legal_units — потребує ручної перевірки актуальності.`,
                    requires_lawyer_decision: true,
                });
            }
        }
    }

    // 2. Один компактний LLM-прохід для перевірки юридичної логіки
    const llmAudit = await generateJson<{ findings?: AuditFinding[] }>(
        LEGAL_AUDIT_PROMPT,
        `<GOVERNING_ACTS>\n${JSON.stringify(profile.governing_acts, null, 2)}\n</GOVERNING_ACTS>\n\n<DOCUMENT>\n${fullText.slice(0, 12000)}\n</DOCUMENT>`
    );

    if (Array.isArray(llmAudit.findings)) {
        findings.push(...llmAudit.findings);
    }

    return AuditReportSchema.parse({
        level: "legal",
        passed: !findings.some((f) => f.severity === "error" || f.severity === "critical"),
        findings,
    });
}

const LANGUAGE_AUDIT_PROMPT = `Ти — редактор юридичних текстів українською мовою (Language Validator).
Перевір документ на: орфографію, пунктуацію, граматику, синтаксис, русизми, повтори, двозначні або непрофесійні формулювання.
Поверни JSON строго виду:
{
  "findings": [
    {
      "severity": "info" | "warning" | "error",
      "before": "точний фрагмент з помилкою",
      "after": "виправлений варіант",
      "reason": "коротке пояснення",
      "requires_lawyer_decision": false
    }
  ]
}
Якщо суттєвих мовних помилок немає — поверни порожній масив "findings": [].`;

/**
 * D. Мовна перевірка (1 LLM-прохід)
 */
async function runLanguageCheck(
    content: DocumentContent
): Promise<AuditReport> {
    const fullText = flattenDocumentText(content);
    const raw = await generateJson<{ findings?: AuditFinding[] }>(
        LANGUAGE_AUDIT_PROMPT,
        `<DOCUMENT>\n${fullText.slice(0, 12000)}\n</DOCUMENT>`
    );

    const findings = Array.isArray(raw.findings) ? raw.findings : [];
    return AuditReportSchema.parse({
        level: "language",
        passed: !findings.some((f) => f.severity === "error" || f.severity === "critical"),
        findings,
    });
}

/**
 * Запускає всі 5 рівнів перевірки паралельно (детерміновані миттєво + 2 LLM-проходи).
 */
export async function runFullDocumentValidation(
    content: DocumentContent,
    profile: RuntimeProfile,
    knownData: Record<string, KnownFact>
): Promise<{
    reports: AuditReport[];
    allPassed: boolean;
    needsLawyerAttention: AuditFinding[];
}> {
    const factual = runFactualCheck(content, knownData);
    const procedural = runProceduralCheck(content, profile);
    const formatting = runFormattingCheck(content, profile);
    const [legal, language] = await Promise.all([
        runLegalCheck(content, profile),
        runLanguageCheck(content),
    ]);

    const reports = [legal, procedural, factual, language, formatting];
    const allPassed = reports.every((r) => r.passed);
    const needsLawyerAttention = reports.flatMap((r) =>
        r.findings.filter((f) => f.requires_lawyer_decision)
    );

    return { reports, allPassed, needsLawyerAttention };
}