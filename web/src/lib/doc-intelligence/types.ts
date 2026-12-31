import { z } from "zod";

/**
 * Походження вимоги: критично, щоб НЕ видавати рекомендацію чи діловодство за закон.
 */
export const RequirementBasisSchema = z.enum([
    "statutory",       // прямо встановлено законом / кодексом
    "authority_rule",  // вимога конкретного органу / суду / міністерства
    "office_practice", // загальноприйняті правила діловодства
    "recommendation",  // професійна рекомендація
    "lawyer_template", // побажання або зразок адвоката
    "unknown",         // достовірно встановити не вдалося
]);
export type RequirementBasis = z.infer<typeof RequirementBasisSchema>;

export const DocFamilySchema = z.enum([
    "процесуальний",
    "договір",
    "звернення",
    "військовий",
    "претензія",
    "адвокатський_запит",
    "інше",
]);
export type DocFamily = z.infer<typeof DocFamilySchema>;

export const GoverningActRefSchema = z.object({
    act_id: z.union([z.number(), z.string()]).nullable().optional(),
    short_code: z.string().nullable().optional(),
    title: z.string(),
    articles: z.array(z.string()).default([]),
    edition_date: z.string().nullable().optional(),
    note: z.string().nullable().optional(),
    verified_in_db: z.boolean().default(false),
});

export const StructureSectionSchema = z.object({
    key: z.string(),
    title: z.string(),
    order: z.number().int().min(1),
    required: z.boolean().default(true),
    description: z.string().default(""),
    basis: RequirementBasisSchema.default("recommendation"),
});

export const RequisiteRuleSchema = z.object({
    key: z.string(),
    label: z.string(),
    required: z.boolean().default(true),
    basis: RequirementBasisSchema,
    source_ref: z.string().nullable().optional(),
    consequence_if_missing: z.string().nullable().optional(),
});

export const RequiredInputSchema = z.object({
    key: z.string(),
    label: z.string(),
    criticality: z.enum(["mandatory", "conditional", "optional"]),
    condition: z.string().nullable().optional(),
    reason: z.string(),
    example: z.string().nullable().optional(),
});

export const AttachmentRuleSchema = z.object({
    title: z.string(),
    category: z.enum(["mandatory", "recommended", "conditional"]),
    basis: RequirementBasisSchema,
    source_ref: z.string().nullable().optional(),
    condition: z.string().nullable().optional(),
    certification_note: z.string().nullable().optional(),
    copies_note: z.string().nullable().optional(),
});

export const FormattingRulesSchema = z.object({
    page_size: z.enum(["A4"]).default("A4"),
    orientation: z.enum(["portrait", "landscape"]).default("portrait"),
    margins_mm: z
        .object({
            top: z.number().default(20),
            right: z.number().default(15),
            bottom: z.number().default(20),
            left: z.number().default(30),
        })
        .default({ top: 20, right: 15, bottom: 20, left: 30 }),
    font_family: z.string().default("Times New Roman"),
    font_size_pt: z.number().default(14),
    line_spacing: z.number().default(1.15),
    paragraph_indent_cm: z.number().default(1.25),
    alignment: z.enum(["justify", "left", "center"]).default("justify"),
    page_numbering: z.boolean().default(true),
    basis: RequirementBasisSchema.default("office_practice"),
    notes: z.string().nullable().optional(),
});

export const RejectionRiskSchema = z.object({
    issue: z.string(),
    consequence: z.string(), // повернення / залишення без руху / відмова в прийнятті
    basis: RequirementBasisSchema,
    source_ref: z.string().nullable().optional(),
});

/**
 * Оперативний профіль документа.
 * Використовується для БУДЬ-ЯКОГО документа — навіть якщо його ще немає в document_profiles.
 */
export const RuntimeProfileSchema = z.object({
    slug: z.string(),
    title: z.string(),
    doc_family: DocFamilySchema.default("інше"),
    law_branches: z.array(z.string()).default([]),
    purpose: z.string(),
    target_authority_type: z.string(),
    has_statutory_form: z.boolean().default(false),
    governing_acts: z.array(GoverningActRefSchema).default([]),
    structure_schema: z.array(StructureSectionSchema).default([]),
    requisites_schema: z.array(RequisiteRuleSchema).default([]),
    required_inputs: z.array(RequiredInputSchema).default([]),
    attachments_rules: z.array(AttachmentRuleSchema).default([]),
    formatting_rules: FormattingRulesSchema.default({
  page_size: "A4",
  orientation: "portrait",
  margins_mm: { top: 20, right: 15, bottom: 20, left: 30 },
  font_family: "Times New Roman",
  font_size_pt: 14,
  line_spacing: 1.15,
  paragraph_indent_cm: 1.25,
  alignment: "justify",
  page_numbering: true,
  basis: "office_practice",
}),
    rejection_risks: z.array(RejectionRiskSchema).default([]),
    uncertainty_notes: z.array(z.string()).default([]),
    discovered_from_scratch: z.boolean().default(true),
    last_verified_at: z.string().optional(),
});
export type RuntimeProfile = z.infer<typeof RuntimeProfileSchema>;

/**
 * Факт, витягнутий із матеріалів справи або наданий адвокатом.
 */
export const KnownFactSchema = z.object({
    value: z.string(),
    source: z.string(), // напр. 'dogovir.pdf, стор. 3' або 'відповідь адвоката'
    confidence: z.enum(["high", "medium", "low"]).default("high"),
    verified_by_lawyer: z.boolean().default(false),
});
export type KnownFact = z.infer<typeof KnownFactSchema>;

export const OpenQuestionSchema = z.object({
    key: z.string(),
    question: z.string(),
    importance: z.enum(["mandatory", "conditional", "optional"]),
    reason: z.string(),
    asked: z.boolean().default(false),
    resolved: z.boolean().default(false),
});
export type OpenQuestion = z.infer<typeof OpenQuestionSchema>;

export const ContradictionItemSchema = z.object({
    topic: z.string(),
    source_a: z.string(),
    value_a: z.string(),
    source_b: z.string(),
    value_b: z.string(),
    severity: z.enum(["low", "medium", "high"]).default("medium"),
});
export type ContradictionItem = z.infer<typeof ContradictionItemSchema>;

/**
 * Окремий блок додатків у 4 категоріях.
 */
export const AttachmentEntrySchema = z.object({
    title: z.string(),
    reason: z.string(),
    source_ref: z.string().nullable().optional(),
    existing_file_name: z.string().nullable().optional(), // якщо вже є в case_files
    notes: z.string().nullable().optional(),
});

export const AttachmentPlanSchema = z.object({
    mandatory: z.array(AttachmentEntrySchema).default([]),
    recommended: z.array(AttachmentEntrySchema).default([]),
    missing: z.array(AttachmentEntrySchema).default([]),
    conditional: z.array(AttachmentEntrySchema).default([]),
});
export type AttachmentPlan = z.infer<typeof AttachmentPlanSchema>;

/**
 * Структурований вміст готового документа (для DOCX та PDF).
 */
export const DocumentContentSchema = z.object({
    header_lines: z.array(z.string()).default([]), // адресат, учасники, реквізити (праворуч)
    title: z.string(),
    subtitle: z.string().nullable().optional(),
    sections: z
        .array(
            z.object({
                key: z.string(),
                heading: z.string().nullable().optional(),
                paragraphs: z.array(z.string()).default([]),
            })
        )
        .default([]),
    claims: z.array(z.string()).default([]), // прохальна частина / вимоги
    attachments_list: z.array(z.string()).default([]),
    signature_block: z
        .object({
            date_place: z.string().nullable().optional(),
            role_label: z.string().default("Адвокат"),
            name: z.string().default("[ЗАПОВНИТИ: ПІБ]"),
        })
        .default({ role_label: "Адвокат", name: "[ЗАПОВНИТИ: ПІБ]" }),
    placeholders_remaining: z.array(z.string()).default([]),
});
export type DocumentContent = z.infer<typeof DocumentContentSchema>;

/**
 * Результат 5-рівневої перевірки.
 */
export const AuditLevelSchema = z.enum([
    "legal",
    "procedural",
    "factual",
    "language",
    "formatting",
]);
export type AuditLevel = z.infer<typeof AuditLevelSchema>;

export const AuditFindingSchema = z.object({
    severity: z.enum(["info", "warning", "error", "critical"]),
    before: z.string().nullable().optional(),
    after: z.string().nullable().optional(),
    reason: z.string(),
    source_ref: z.string().nullable().optional(),
    requires_lawyer_decision: z.boolean().default(false),
});
export type AuditFinding = z.infer<typeof AuditFindingSchema>;

export const AuditReportSchema = z.object({
    level: AuditLevelSchema,
    passed: z.boolean(),
    findings: z.array(AuditFindingSchema).default([]),
});
export type AuditReport = z.infer<typeof AuditReportSchema>;

/**
 * Заготовка під майбутній стильовий паспорт адвоката (з doc_templates).
 * Закон завжди має пріоритет над стилем/зразком.
 */
export const LawyerStyleProfileSchema = z.object({
    template_id: z.string().nullable().optional(),
    style_notes: z.string().nullable().optional(),
    preferred_openings: z.array(z.string()).default([]),
    preferred_closings: z.array(z.string()).default([]),
    formatting_override: FormattingRulesSchema.partial().optional(),
});
export type LawyerStyleProfile = z.infer<typeof LawyerStyleProfileSchema>;

export const DraftStatusSchema = z.enum([
    "researching",
    "analyzing_case",
    "gathering_info",
    "drafting",
    "validating",
    "ready",
    "needs_lawyer_input",
]);
export type DraftStatus = z.infer<typeof DraftStatusSchema>;