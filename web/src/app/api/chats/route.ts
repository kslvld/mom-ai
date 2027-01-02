import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";

type NormalizedCitation = {
    title: string;
    article: string;
    valid_from: string;
    valid_to: string | null;
    source_url: string | null;
};

type NormalizedCourtCitation = {
    court: string;
    case_number: string;
    decision_date: string | null;
    title: string;
    status: string;
    source_url: string | null;
};

type NormalizedExternalSource = {
    url: string;
    title: string;
};

function normalizeMessageRow(row: {
    id: string;
    role: string;
    content: string;
    attachments: unknown;
    citations: unknown;
    created_at: string;
}) {
    const raw = row.citations;
    const isMetaObject = raw && typeof raw === "object" && !Array.isArray(raw);
    const meta = isMetaObject ? (raw as Record<string, unknown>) : null;

    const norms: NormalizedCitation[] = meta
        ? (Array.isArray(meta.norms) ? (meta.norms as NormalizedCitation[]) : [])
        : Array.isArray(raw)
            ? (raw as NormalizedCitation[])
            : [];

    const courtCitations: NormalizedCourtCitation[] = Array.isArray(meta?.courtCitations)
        ? (meta.courtCitations as NormalizedCourtCitation[])
        : [];

    const externalSources: NormalizedExternalSource[] = Array.isArray(meta?.externalSources)
        ? (meta.externalSources as NormalizedExternalSource[])
        : [];

    const toolTrace = Array.isArray(meta?.toolTrace) ? meta.toolTrace : [];

    return {
        id: row.id,
        role: row.role,
        content: row.content,
        attachments: Array.isArray(row.attachments) ? row.attachments : [],
        citations: norms,
        courtCitations,
        externalSources,
        verification: meta?.verification ?? null,
        criticalReview: meta?.criticalReview ?? null,
        contradictionReport: meta?.contradictionReport ?? null,
        toolTrace,
        usedFallback: Boolean(meta?.usedFallback),
        modelUsed: typeof meta?.modelUsed === "string" ? meta.modelUsed : undefined,
        created_at: row.created_at,
    };
}

export async function GET(req: Request) {
    try {
        const { searchParams } = new URL(req.url);
        const chatId = searchParams.get("chatId");

        // Якщо передано chatId — повертаємо повідомлення конкретного чату з повним мета-блоком
        if (chatId) {
            const { data, error } = await supabaseAdmin
                .from("messages")
                .select("id, role, content, attachments, citations, created_at")
                .eq("chat_id", chatId)
                .order("created_at", { ascending: true });

            if (error) throw error;

            const messages = ((data ?? []) as Array<{
                id: string;
                role: string;
                content: string;
                attachments: unknown;
                citations: unknown;
                created_at: string;
            }>).map(normalizeMessageRow);

            return NextResponse.json({ messages });
        }

        // Інакше — список усіх чатів для лівої панелі
        const { data, error } = await supabaseAdmin
            .from("chats")
            .select("id, case_id, title, created_at, updated_at")
            .order("updated_at", { ascending: false })
            .limit(40);

        if (error) throw error;
        return NextResponse.json({ chats: data ?? [] });
    } catch (err: unknown) {
        const message = err instanceof Error ? err.message : "Помилка завантаження чатів";
        return NextResponse.json({ error: message }, { status: 500 });
    }
}

export async function DELETE(req: Request) {
    try {
        const { searchParams } = new URL(req.url);
        const chatId = searchParams.get("chatId");
        if (!chatId) {
            return NextResponse.json({ error: "Не передано chatId" }, { status: 400 });
        }

        const { error } = await supabaseAdmin.from("chats").delete().eq("id", chatId);
        if (error) throw error;
        return NextResponse.json({ ok: true });
    } catch (err: unknown) {
        const message = err instanceof Error ? err.message : "Помилка видалення чату";
        return NextResponse.json({ error: message }, { status: 500 });
    }
}

export async function POST(req: Request) {
    try {
        const body = await req.json().catch(() => ({}));
        const title = String(body.title ?? "Новий чат").trim().slice(0, 80);
        const caseId = body.caseId || null;

        const { data, error } = await supabaseAdmin
            .from("chats")
            .insert({ title, case_id: caseId })
            .select("id, title, case_id, created_at")
            .single();

        if (error) throw error;
        return NextResponse.json({ chat: data, chatId: data.id });
    } catch (err: unknown) {
        const message = err instanceof Error ? err.message : "Помилка створення чату";
        return NextResponse.json({ error: message }, { status: 500 });
    }
}