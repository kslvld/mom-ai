import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";

export async function GET(req: Request) {
    try {
        const { searchParams } = new URL(req.url);
        const chatId = searchParams.get("chatId");

        // Якщо передано chatId — повертаємо повідомлення конкретного чату
        if (chatId) {
            const { data, error } = await supabaseAdmin
                .from("messages")
                .select("id, role, content, citations, created_at")
                .eq("chat_id", chatId)
                .order("created_at", { ascending: true });

            if (error) throw error;
            return NextResponse.json({ messages: data ?? [] });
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