import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";

export async function GET() {
    try {
        const [newsRes, syncRes] = await Promise.all([
            supabaseAdmin
                .from("legal_news")
                .select("id, title, summary, category, source_url, published_at, is_read")
                .order("published_at", { ascending: false })
                .limit(50),
            supabaseAdmin
                .from("sync_runs")
                .select("id, status, started_at, finished_at, summary")
                .order("started_at", { ascending: false })
                .limit(1),
        ]);

        if (newsRes.error) throw newsRes.error;

        const lastSyncRun = syncRes.error ? null : (syncRes.data?.[0] ?? null);

        return NextResponse.json({
            news: newsRes.data ?? [],
            lastSyncRun,
        });
    } catch (err: unknown) {
        const message = err instanceof Error ? err.message : "Помилка завантаження новин";
        return NextResponse.json({ error: message }, { status: 500 });
    }
}

export async function PATCH(req: Request) {
    try {
        const body = await req.json();
        const id = body.id;
        if (!id) return NextResponse.json({ error: "Не передано id" }, { status: 400 });

        const { error } = await supabaseAdmin
            .from("legal_news")
            .update({ is_read: true })
            .eq("id", id);

        if (error) throw error;
        return NextResponse.json({ ok: true });
    } catch (err: unknown) {
        const message = err instanceof Error ? err.message : "Помилка оновлення новини";
        return NextResponse.json({ error: message }, { status: 500 });
    }
}