import { supabaseAdmin } from "@/lib/supabase";
import { classifyDocumentRequest } from "./classifier";
import { cacheDiscoveredProfile, resolveRuntimeProfile } from "./discovery";
import { extractFactsFromCase } from "./case-extractor";
import {
    buildOpenQuestions,
    hasMissingMandatoryInputs,
    parseLawyerAnswers,
    extractInitialFacts,
} from "./interview";
import { buildAttachmentPlan } from "./attachments";
import { generateDocumentContent } from "./generator";
import {
    buildDocxBuffer,
    renderDocumentToPrintHtml,
    resolveEffectiveFormatting,
} from "./formatter";
import { runFullDocumentValidation } from "./validator";
import type {
    AttachmentPlan,
    AuditFinding,
    AuditReport,
    ContradictionItem,
    DocumentContent,
    DraftStatus,
    KnownFact,
    LawyerStyleProfile,
    OpenQuestion,
    RuntimeProfile,
} from "./types";

export type OrchestratorInput = {
    chatId: string;
    userMessage: string;
    caseId?: string | null;
    draftId?: string | null;
    allowPartialDraft?: boolean; // згенерувати проєкт із [ЗАПОВНИТИ], якщо бракує даних
    lawyerStyle?: LawyerStyleProfile | null;
    targetDate?: string;
};

export type OrchestratorResult = {
    draftId: string;
    status: DraftStatus;
    profile: RuntimeProfile;
    fromCache: boolean;
    openQuestions: OpenQuestion[];
    contradictions: ContradictionItem[];
    attachmentPlan: AttachmentPlan;
    content?: DocumentContent;
    docxBuffer?: Uint8Array;
    printHtml?: string;
    auditReports?: AuditReport[];
    needsLawyerAttention?: AuditFinding[];
    message: string;
};

function assertDraftOk(
    error: { message: string } | null,
    context: string
): void {
    if (error) {
        throw new Error(`${context}: ${error.message}`);
    }
}

/**
 * Єдиний наскрізний Zero-Shot оркестратор.
 * Працює для БУДЬ-ЯКОГО юридичного документа — навіть якщо його ніколи не було в document_profiles.
 */
export async function runDocumentOrchestrator(
    input: OrchestratorInput
): Promise<OrchestratorResult> {
    const {
        chatId,
        userMessage,
        caseId = null,
        allowPartialDraft = false,
        lawyerStyle = null,
        targetDate,
    } = input;

    let draftId = input.draftId ?? null;
    let profile: RuntimeProfile;
    let profileId: string | null = null;
    let fromCache = false;
    let knownData: Record<string, KnownFact> = {};
    let openQuestions: OpenQuestion[] = [];
    let contradictions: ContradictionItem[] = [];

    // 1. Якщо продовжуємо існуючу чернетку (відповідь адвоката на питання інтерв'ю)
    if (draftId) {
        const { data: existingDraft, error } = await supabaseAdmin
            .from("document_drafts")
            .select("*")
            .eq("id", draftId)
            .single();

        if (error || !existingDraft) {
            throw new Error("Не знайдено чернетку документа для продовження.");
        }

        profile = existingDraft.runtime_profile as RuntimeProfile;
        profileId = existingDraft.profile_id ?? null;
        knownData = (existingDraft.known_data as Record<string, KnownFact>) ?? {};
        openQuestions = (existingDraft.open_questions as OpenQuestion[]) ?? [];
        contradictions = (existingDraft.contradictions as ContradictionItem[]) ?? [];

        const parsed = await parseLawyerAnswers(
            userMessage,
            openQuestions,
            knownData
        );
        knownData = parsed.updatedKnown;
        openQuestions = parsed.stillOpen;
    } else {
        // 2. Новий запит: класифікація та дослідження вимог документа
        const classification = await classifyDocumentRequest(userMessage);

        const resolved = await resolveRuntimeProfile(
            classification,
            targetDate
        );

        profile = resolved.profile;
        profileId = resolved.profileId;
        fromCache = resolved.fromCache;

        // 3. Витягуємо факти безпосередньо з першого повідомлення адвоката
        const initialFacts = await extractInitialFacts(
            userMessage,
            profile
        );

        knownData = {
            ...knownData,
            ...initialFacts,
        };

        // Створюємо чернетку вже з витягнутими фактами
        const { data: createdDraft, error } = await supabaseAdmin
            .from("document_drafts")
            .insert({
                chat_id: chatId,
                case_id: caseId,
                profile_id: profileId,
                runtime_profile: profile,
                known_data: knownData,
                open_questions: [],
                status: caseId ? "analyzing_case" : "gathering_info",
            })
            .select("id")
            .single();

        if (error || !createdDraft) {
            throw new Error(
                `Помилка створення чернетки: ${error?.message}`
            );
        }

        draftId = createdDraft.id as string;
    }

    // 3. Якщо прив'язана справа — спершу досліджуємо її матеріали перед питаннями адвокату
    let availableFiles: Array<{
        file_name: string;
        doc_type?: string | null;
        summary?: string | null;
    }> = [];

    if (caseId) {
        const extracted = await extractFactsFromCase(caseId, profile, knownData);
        knownData = extracted.knownData;
        if (extracted.contradictions.length > 0) {
            contradictions = extracted.contradictions;
        }
        availableFiles = extracted.availableFiles;
    }

    // 4. Формуємо план додатків у 4 категоріях
    const attachmentPlan = buildAttachmentPlan(profile, availableFiles);

    // 5. Перевіряємо, чи бракує критично важливих даних
    const missingMandatory = hasMissingMandatoryInputs(profile, knownData);
    if (missingMandatory && !allowPartialDraft) {
        openQuestions = buildOpenQuestions(profile, knownData, 5);

        const { error: gatheringErr } = await supabaseAdmin
            .from("document_drafts")
            .update({
                status: "gathering_info",
                known_data: knownData,
                open_questions: openQuestions,
                contradictions,
                attachments_plan: attachmentPlan,
            })
            .eq("id", draftId);
        assertDraftOk(gatheringErr, "Не вдалося зберегти стан опитування чернетки");

        const lines = [
            `Я визначив тип документа: **${profile.title}**${fromCache ? "" : " (вимоги досліджено автономно)"
            }.`,
            contradictions.length > 0
                ? `\nВиявлено суперечності в матеріалах справи (${contradictions.length}) — будь ласка, уточніть перед підготовкою.`
                : "",
            `\nЩоб підготувати коректний документ без вигаданих фактів, уточніть:`,
            ...openQuestions.map(
                (q, i) => `${i + 1}. **${q.question}** — ${q.reason}`
            ),
            `\n*(Або напишіть «підготуй проєкт із порожніми полями», і я сформую чернетку з маркерами [ЗАПОВНИТИ].)*`,
        ].filter(Boolean);

        return {
            draftId: draftId as string,
            status: "gathering_info",
            profile,
            fromCache,
            openQuestions,
            contradictions,
            attachmentPlan,
            message: lines.join("\n"),
        };
    }

    // 6. Генерація структурованого документа
    const { error: draftStageErr } = await supabaseAdmin
        .from("document_drafts")
        .update({
            status: "validating",
            known_data: knownData,
            open_questions: openQuestions,
            contradictions,
            attachments_plan: attachmentPlan,
        })
        .eq("id", draftId);
    assertDraftOk(draftStageErr, "Не вдалося оновити статус чернетки перед генерацією");

    let content = await generateDocumentContent({
        profile,
        knownData,
        attachmentPlan,
        userInstructions: userMessage,
        lawyerStyle,
    });

    // 7. 5-рівнева перевірка (+ 1 цикл самовиправлення при критичних/технічних помилках)
    let validation = await runFullDocumentValidation(content, profile, knownData);
    let iteration = 1;

    if (!validation.allPassed) {
        const autoFixNotes = validation.reports
            .flatMap((r) =>
                r.findings.filter((f) => !f.requires_lawyer_decision && f.after)
            )
            .map((f) => `- Замінити "${f.before ?? ""}" на "${f.after}" (${f.reason})`)
            .join("\n");

        if (autoFixNotes) {
            content = await generateDocumentContent({
                profile,
                knownData,
                attachmentPlan,
                userInstructions: `${userMessage}\n\nВиправ наступні зауваження перевірки:\n${autoFixNotes}`,
                lawyerStyle,
            });
            iteration = 2;
            validation = await runFullDocumentValidation(content, profile, knownData);
        }
    }

    // Записуємо журнал перевірок у document_audit_logs
    const { error: auditErr } = await supabaseAdmin.from("document_audit_logs").insert(
        validation.reports.map((r) => ({
            draft_id: draftId,
            iteration,
            level: r.level,
            findings: r.findings,
            passed: r.passed,
        }))
    );
    assertDraftOk(auditErr, "Не вдалося записати журнал перевірок документа");

    // 8. Оформлення DOCX та HTML для друку/PDF
    const effectiveRules = resolveEffectiveFormatting(profile, lawyerStyle);
    const docxBuffer = await buildDocxBuffer(content, effectiveRules);
    const printHtml = renderDocumentToPrintHtml(content, effectiveRules);

    // 9. Опціональне кешування нового профілю у document_profiles після успішного циклу
    if (!fromCache && profile.discovered_from_scratch) {
        const cachedId = await cacheDiscoveredProfile(profile);
        if (cachedId) profileId = cachedId;
    }

    const finalStatus: DraftStatus =
        validation.needsLawyerAttention.length > 0 ||
            content.placeholders_remaining.length > 0
            ? "needs_lawyer_input"
            : "ready";

    const { error: finalDraftErr } = await supabaseAdmin
        .from("document_drafts")
        .update({
            profile_id: profileId,
            status: finalStatus,
            content_json: content,
            attachments_plan: attachmentPlan,
            open_questions: openQuestions,
            contradictions,
        })
        .eq("id", draftId);
    assertDraftOk(finalDraftErr, "Не вдалося зберегти фінальну чернетку документа");

    const summaryMsg = [
        `Готово: **${content.title}** (${fromCache ? "профіль із кешу" : "новий документ, досліджено автономно"}).`,
        `Перевірка (5 рівнів): ${validation.allPassed ? "пройдено без критичних помилок" : "виявлено зауваження для перевірки адвокатом"}.`,
        content.placeholders_remaining.length > 0
            ? `Незаповнені поля (${content.placeholders_remaining.length}): ${content.placeholders_remaining.join(", ")}.`
            : "",
        attachmentPlan.missing.length > 0
            ? `Відсутні додатки у матеріалах справи: ${attachmentPlan.missing.map((m) => m.title).join("; ")}.`
            : "",
    ]
        .filter(Boolean)
        .join("\n");

    return {
        draftId: draftId as string,
        status: finalStatus,
        profile,
        fromCache,
        openQuestions,
        contradictions,
        attachmentPlan,
        content,
        docxBuffer,
        printHtml,
        auditReports: validation.reports,
        needsLawyerAttention: validation.needsLawyerAttention,
        message: summaryMsg,
    };
}