import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";
import { runDocumentOrchestrator } from "@/lib/doc-intelligence/orchestrator";
import { buildDocxBuffer } from "@/lib/doc-intelligence/formatter";
import type {
    DocumentContent,
    LawyerStyleProfile,
    RuntimeProfile,
} from "@/lib/doc-intelligence/types";

/**
 * GET /api/documents                  → список останніх 30 чернеток
 * GET /api/documents?chatId=...       → чернетки конкретного чату
 * GET /api/documents?draftId=...      → повна чернетка (або ?format=docx)
 */
export async function GET(req: NextRequest) {
    try {
        const { searchParams } = new URL(req.url);
        const draftId = searchParams.get("draftId");
        const chatId = searchParams.get("chatId");
        const format = searchParams.get("format");

        if (draftId) {
            const { data: draft, error } = await supabaseAdmin
                .from("document_drafts")
                .select("*")
                .eq("id", draftId)
                .single();

            if (error || !draft) {
                return NextResponse.json(
                    { error: "Чернетку документа не знайдено." },
                    { status: 404 }
                );
            }

            if (format === "docx") {
                const content = draft.content_json as DocumentContent | null;
                const profile = draft.runtime_profile as RuntimeProfile | null;
                if (!content?.title || !profile?.formatting_rules) {
                    return NextResponse.json(
                        { error: "Документ ще не згенерований для експорту в DOCX." },
                        { status: 400 }
                    );
                }
                const bytes = await buildDocxBuffer(content, profile.formatting_rules);
                const safeName = encodeURIComponent(
                    `${profile.slug || "document"}.docx`
                );
                return new NextResponse(Buffer.from(bytes), {
                    status: 200,
                    headers: {
                        "Content-Type":
                            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                        "Content-Disposition": `attachment; filename="${safeName}"`,
                    },
                });
            }

            const { data: auditLogs } = await supabaseAdmin
                .from("document_audit_logs")
                .select("*")
                .eq("draft_id", draftId)
                .order("iteration", { ascending: false });

            return NextResponse.json({ draft, auditLogs: auditLogs ?? [] });
        }

        let query = supabaseAdmin
            .from("document_drafts")
            .select("id, chat_id, case_id, profile_id, status, updated_at, runtime_profile")
            .order("updated_at", { ascending: false })
            .limit(30);

        if (chatId) {
            query = query.eq("chat_id", chatId);
        }

        const { data: drafts, error } = await query;

        if (error) {
            return NextResponse.json({ error: error.message }, { status: 500 });
        }
        return NextResponse.json({ drafts: drafts ?? [] });
    } catch (err: unknown) {
        const message = err instanceof Error ? err.message : "Невідома помилка";
        return NextResponse.json({ error: message }, { status: 500 });
    }
}

/**
 * POST /api/documents
 * Запускає повний Zero-Shot цикл або продовжує існуюче інтерв'ю по draftId.
 */
export async function POST(req: NextRequest) {
    try {
        const body = (await req.json()) as {
            chatId?: string;
            message?: string;
            caseId?: string | null;
            draftId?: string | null;
            allowPartialDraft?: boolean;
            lawyerStyle?: LawyerStyleProfile | null;
            targetDate?: string;
        };

        const chatId = body.chatId?.trim();
        const message = body.message?.trim();

        if (!chatId || !message) {
            return NextResponse.json(
                { error: "Поля chatId та message є обов'язковими." },
                { status: 400 }
            );
        }

        const result = await runDocumentOrchestrator({
            chatId,
            userMessage: message,
            caseId: body.caseId ?? null,
            draftId: body.draftId ?? null,
            allowPartialDraft: Boolean(body.allowPartialDraft),
            lawyerStyle: body.lawyerStyle ?? null,
            targetDate: body.targetDate,
        });

        const docxBase64 = result.docxBuffer
            ? Buffer.from(result.docxBuffer).toString("base64")
            : null;

        return NextResponse.json({
            draftId: result.draftId,
            status: result.status,
            fromCache: result.fromCache,
            profileTitle: result.profile.title,
            profileSlug: result.profile.slug,
            message: result.message,
            openQuestions: result.openQuestions,
            contradictions: result.contradictions,
            attachmentPlan: result.attachmentPlan,
            content: result.content ?? null,
            printHtml: result.printHtml ?? null,
            auditReports: result.auditReports ?? [],
            needsLawyerAttention: result.needsLawyerAttention ?? [],
            hasDocx: Boolean(docxBase64),
            docxBase64,
        });
    } catch (err: unknown) {
        const message = err instanceof Error ? err.message : "Невідома помилка";
        console.error("[/api/documents] Error:", message);
        return NextResponse.json({ error: message }, { status: 500 });
    }
}