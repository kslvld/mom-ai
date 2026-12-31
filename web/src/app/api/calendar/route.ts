import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";

export async function GET() {
    try {
        const { data, error } = await supabaseAdmin
            .from("calendar_events")
            .select("id, case_id, title, event_at, notes, created_at")
            .order("event_at", { ascending: true });

        if (error) throw error;
        return NextResponse.json({ events: data ?? [] });
    } catch (err: unknown) {
        const message = err instanceof Error ? err.message : "Помилка завантаження календаря";
        return NextResponse.json({ error: message }, { status: 500 });
    }
}

export async function POST(req: Request) {
    try {
        const body = await req.json();
        const title = String(body.title ?? "").trim();
        const eventAt = String(body.event_at ?? "").trim();

        if (!title || !eventAt) {
            return NextResponse.json({ error: "Вкажіть назву та дату/час події" }, { status: 400 });
        }

        const { data, error } = await supabaseAdmin
            .from("calendar_events")
            .insert({
                title,
                event_at: new Date(eventAt).toISOString(),
                case_id: body.case_id || null,
                notes: body.notes || null,
            })
            .select("*")
            .single();

        if (error) throw error;
        return NextResponse.json({ event: data });
    } catch (err: unknown) {
        const message = err instanceof Error ? err.message : "Помилка створення події";
        return NextResponse.json({ error: message }, { status: 500 });
    }
}

export async function DELETE(req: Request) {
    try {
        const { searchParams } = new URL(req.url);
        const id = searchParams.get("id");
        if (!id) return NextResponse.json({ error: "Не передано id" }, { status: 400 });

        const { error } = await supabaseAdmin.from("calendar_events").delete().eq("id", id);
        if (error) throw error;
        return NextResponse.json({ ok: true });
    } catch (err: unknown) {
        const message = err instanceof Error ? err.message : "Помилка видалення події";
        return NextResponse.json({ error: message }, { status: 500 });
    }
}