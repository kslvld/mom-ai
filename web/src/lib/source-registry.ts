import { supabaseAdmin } from "@/lib/supabase";

export type ExternalSourceEntry = {
    url: string;
    host: string;
    title: string;
    excerpt: string;
    fetchedAt: string;
    fromCache: boolean;
};

const EXTERNAL_CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 годин
const memoryCache = new Map<string, ExternalSourceEntry>();

export function getCachedExternalSource(url: string): ExternalSourceEntry | null {
    const hit = memoryCache.get(url);
    if (!hit) return null;
    const age = Date.now() - Date.parse(hit.fetchedAt);
    if (!Number.isFinite(age) || age > EXTERNAL_CACHE_TTL_MS) {
        memoryCache.delete(url);
        return null;
    }
    return { ...hit, fromCache: true };
}

export async function recordExternalSourceCheck(params: {
    url: string;
    host: string;
    title: string;
    excerpt: string;
    status: "ok" | "error";
    errorMessage?: string;
}): Promise<ExternalSourceEntry> {
    const fetchedAt = new Date().toISOString();
    const entry: ExternalSourceEntry = {
        url: params.url,
        host: params.host,
        title: params.title,
        excerpt: params.excerpt,
        fetchedAt,
        fromCache: false,
    };

    if (params.status === "ok") {
        memoryCache.set(params.url, entry);
    }

    // Опціональний запис у source_registry (не ламає запит, якщо таблиця/колонки ще не мігровані)
    try {
        await supabaseAdmin.from("source_registry").upsert(
            {
                source_url: params.url,
                host: params.host,
                title: params.title.slice(0, 250),
                last_status: params.status,
                last_error: params.errorMessage?.slice(0, 500) ?? null,
                checked_at: fetchedAt,
            },
            { onConflict: "source_url" }
        );
    } catch (err) {
        console.warn("[source-registry] Пропущено запис у БД:", err);
    }

    return entry;
}

export async function getLatestSyncSummary(): Promise<{
    lastRunAt: string | null;
    status: string | null;
}> {
    try {
        const { data, error } = await supabaseAdmin
            .from("sync_runs")
            .select("finished_at, started_at, status")
            .order("started_at", { ascending: false })
            .limit(1)
            .maybeSingle();

        if (error || !data) {
            return { lastRunAt: null, status: null };
        }
        return {
            lastRunAt: (data.finished_at ?? data.started_at ?? null) as string | null,
            status: (data.status ?? null) as string | null,
        };
    } catch {
        return { lastRunAt: null, status: null };
    }
}