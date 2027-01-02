import { NextResponse } from "next/server";
import { z } from "zod";
import { supabaseAdmin } from "@/lib/supabase";

export type PendingCaseMemoryUpdate = {
    caseId: string;
    facts: string[];
    dates: Array<{ date: string; label: string }>;
    participants: string[];
    sourceNote: string;
    confidence: "hypothesis" | "verified_by_doc";
};

const PatchCaseSchema = z.discriminatedUnion("action", [
    z.object({
        action: z.literal("review_contradiction").optional(),
        caseId: z.string().uuid(),
        contradictionId: z.string().min(1),
        reviewStatus: z.enum(["confirmed", "rejected", "pending"]),
    }),
    z.object({
        action: z.literal("confirm_memory"),
        caseId: z.string().uuid(),
        confirmMemoryUpdate: z.literal(true),
        pendingMemoryUpdate: z.object({
            caseId: z.string().uuid(),
            facts: z.array(z.string().min(1)).default([]),
            dates: z
                .array(
                    z.object({
                        date: z.string().min(1),
                        label: z.string().min(1),
                    })
                )
                .default([]),
            participants: z.array(z.string().min(1)).default([]),
            sourceNote: z.string().default(""),
            confidence: z.enum(["hypothesis", "verified_by_doc"]).default("verified_by_doc"),
        }),
    }),
]);

function mergeUniqueStrings(existing: unknown, incoming: string[]): string[] {
    const base = Array.isArray(existing)
        ? existing.filter((v): v is string => typeof v === "string" && v.trim().length > 0)
        : [];
    const set = new Set(base.map((s) => s.trim()));
    for (const item of incoming) {
        const clean = item.trim();
        if (clean) set.add(clean);
    }
    return Array.from(set);
}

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

            const normalizedContradictions = ((contradictions ?? []) as Array<{
                id: string;
                topic: string | null;
                description: string | null;
                severity: string | null;
                status: string | null;
            }>).map((c) => ({
                id: c.id,
                topic: c.topic ?? "Суперечність",
                severity: c.severity ?? "medium",
                summary: c.description ?? "",
                source_a: null,
                value_a: null,
                source_b: null,
                value_b: null,
                review_status:
                    c.status === "confirmed" || c.status === "rejected" ? c.status : "pending",
            }));

            return NextResponse.json({
                case: caseRow,
                files: files ?? [],
                timeline: timeline ?? [],
                contradictions: normalizedContradictions,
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
                case_memory: { key_facts: [], participants: [], key_dates: [], audit_notes: [] },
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

export async function PATCH(req: Request) {
    try {
        const rawBody = await req.json().catch(() => null);

        // Зворотна сумісність з викликом із page.tsx ({ caseId, contradictionId, reviewStatus })
        const normalizedInput =
            rawBody && typeof rawBody === "object" && !("action" in rawBody) && "contradictionId" in rawBody
                ? { action: "review_contradiction", ...rawBody }
                : rawBody;

        const parsed = PatchCaseSchema.safeParse(normalizedInput);
        if (!parsed.success) {
            return NextResponse.json(
                { error: "Некоректні дані оновлення справи", details: parsed.error.flatten() },
                { status: 400 }
            );
        }

        const payload = parsed.data;

        if (payload.action === "confirm_memory") {
            if (payload.pendingMemoryUpdate.caseId !== payload.caseId) {
                return NextResponse.json(
                    { error: "caseId пропозиції пам'яті не збігається зі справою" },
                    { status: 400 }
                );
            }

            const { data: currentCase, error: readErr } = await supabaseAdmin
                .from("cases")
                .select("id, case_memory")
                .eq("id", payload.caseId)
                .single();

            if (readErr) throw readErr;

            const prevMemory =
                currentCase?.case_memory && typeof currentCase.case_memory === "object"
                    ? (currentCase.case_memory as Record<string, unknown>)
                    : {};

            const prevDates = Array.isArray(prevMemory.key_dates)
                ? (prevMemory.key_dates as Array<{ date?: string; label?: string }>)
                : [];
            const dateMap = new Map<string, { date: string; label: string }>();
            for (const d of prevDates) {
                if (d?.date && d?.label) dateMap.set(`${d.date}::${d.label}`, { date: d.date, label: d.label });
            }
            for (const d of payload.pendingMemoryUpdate.dates) {
                dateMap.set(`${d.date}::${d.label}`, d);
            }

            const prevNotes = Array.isArray(prevMemory.audit_notes)
                ? (prevMemory.audit_notes as string[])
                : [];
            const nextNotes = payload.pendingMemoryUpdate.sourceNote
                ? [
                    ...prevNotes.slice(-19),
                    `[${new Date().toISOString()}] (${payload.pendingMemoryUpdate.confidence}) ${payload.pendingMemoryUpdate.sourceNote}`,
                ]
                : prevNotes;

            const updatedMemory = {
                ...prevMemory,
                key_facts: mergeUniqueStrings(prevMemory.key_facts, payload.pendingMemoryUpdate.facts),
                participants: mergeUniqueStrings(
                    prevMemory.participants,
                    payload.pendingMemoryUpdate.participants
                ),
                key_dates: Array.from(dateMap.values()),
                audit_notes: nextNotes,
                last_confirmed_at: new Date().toISOString(),
            };

            const { data: updatedRow, error: updErr } = await supabaseAdmin
                .from("cases")
                .update({ case_memory: updatedMemory })
                .eq("id", payload.caseId)
                .select("id, case_memory")
                .single();

            if (updErr) throw updErr;
            return NextResponse.json({ ok: true, case: updatedRow });
        }

        const { error } = await supabaseAdmin
            .from("case_contradictions")
            .update({ status: payload.reviewStatus })
            .eq("id", payload.contradictionId)
            .eq("case_id", payload.caseId);

        if (error) throw error;
        return NextResponse.json({
            ok: true,
            contradictionId: payload.contradictionId,
            reviewStatus: payload.reviewStatus,
        });
    } catch (err: unknown) {
        const message = err instanceof Error ? err.message : "Помилка оновлення справи";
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