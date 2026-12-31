import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";

export async function GET(req: Request) {
    try {
        const { searchParams } = new URL(req.url);
        const caseId = searchParams.get("caseId");

        if (caseId) {
            const [{ data: caseRow, error }, { data: files }, { data: timeline }, { data: contradictions }] =
                await Promise.all([
                    supabaseAdmin.from("cases").select("*").eq("id", caseId).single(),
                    supabaseAdmin
                        .from("case_files")
                        .select("id, file_name, doc_type, doc_date, summary, doc_passport, created_at")
                        .eq("case_id", caseId)
                        .order("created_at", { ascending: false }),
                    supabaseAdmin
                        .from("case_timeline")
                        .select("id, event_date, event_date_raw, title, details, participants")
                        .eq("case_id", caseId)
                        .order("event_date", { ascending: true }),
                    supabaseAdmin
                        .from("case_contradictions")
                        .select("id, topic, description, severity, status")
                        .eq("case_id", caseId),
                ]);

            if (error) throw error;
            return NextResponse.json({
                case: caseRow,
                files: files ?? [],
                timeline: timeline ?? [],
                contradictions: contradictions ?? [],
            });
        }

        const { data, error } = await supabaseAdmin
            .from("cases")
            .select("id, title, category, incident_date, case_memory, created_at")
            .order("created_at", { ascending: false });

        if (error) throw error;
        return NextResponse.json({ cases: data ?? [] });
    } catch (err: unknown) {
        const message = err instanceof Error ? err.message : "Помилка завантаження справ";
        return NextResponse.json({ error: message }, { status: 500 });
    }
}

export async function POST(req: Request) {
    try {
        const body = await req.json();
        const title = String(body.title ?? "").trim();
        if (!title) {
            return NextResponse.json({ error: "Вкажіть назву справи" }, { status: 400 });
        }

        const { data, error } = await supabaseAdmin
            .from("cases")
            .insert({
                title,
                category: body.category || "general",
                incident_date: body.incident_date || null,
                case_memory: { key_facts: [], participants: [] },
            })
            .select("*")
            .single();

        if (error) throw error;
        return NextResponse.json({ case: data });
    } catch (err: unknown) {
        const message = err instanceof Error ? err.message : "Помилка створення справи";
        return NextResponse.json({ error: message }, { status: 500 });
    }
}

export async function DELETE(req: Request) {
    try {
        const { searchParams } = new URL(req.url);
        const caseId = searchParams.get("caseId");
        if (!caseId) {
            return NextResponse.json({ error: "Не передано caseId" }, { status: 400 });
        }

        const { error } = await supabaseAdmin.from("cases").delete().eq("id", caseId);
        if (error) throw error;
        return NextResponse.json({ ok: true });
    } catch (err: unknown) {
        const message = err instanceof Error ? err.message : "Помилка видалення справи";
        return NextResponse.json({ error: message }, { status: 500 });
    }
}