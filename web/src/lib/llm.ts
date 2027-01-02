import {
    GoogleGenAI,
    type Content,
    type FunctionDeclaration,
    type Part,
} from "@google/genai";
import Groq from "groq-sdk";

const geminiApiKey = process.env.GEMINI_API_KEY;
const ai = geminiApiKey ? new GoogleGenAI({ apiKey: geminiApiKey }) : null;

const groqApiKey = process.env.GROQ_API_KEY;
const groq = groqApiKey ? new Groq({ apiKey: groqApiKey }) : null;

// Можна перевизначити в web/.env.local без змін коду
export const FAST_MODEL =
    process.env.GEMINI_FAST_MODEL || "gemini-3.5-flash-lite";
export const STRONG_MODEL =
    process.env.GEMINI_STRONG_MODEL || "gemini-3.5-flash-lite";
export const BACKUP_MODEL_1 =
    process.env.GEMINI_BACKUP_MODEL_1 || "gemini-2.5-flash-lite";
export const BACKUP_MODEL_2 =
    process.env.GEMINI_BACKUP_MODEL_2 || "gemini-2.5-flash";
export const GROQ_FALLBACK_MODEL =
    process.env.GROQ_FALLBACK_MODEL || "llama-3.3-70b-versatile";
export const EMBED_MODEL = "gemini-embedding-001";

export type ChatTurn = {
    role: "user" | "assistant";
    content: string;
};

export type InlineAttachment = {
    mimeType: string;
    base64Data: string;
    fileName?: string;
};

const FRIENDLY_OVERLOAD_ERROR = "Спробуйте ще раз через 5-10 секунд";
const RETRY_DELAY_MS = 1500;
const DEFAULT_MAX_WALL_TIME_MS = 50_000;

function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRetryableError(err: unknown): boolean {
    const msg = err instanceof Error ? err.message : String(err ?? "");
    return /429|500|503|504|resource_exhausted|quota|unavailable|high demand|overloaded|internal|timeout/i.test(
        msg
    );
}

function parseJsonSafe<T>(rawText: string): T {
    const cleaned = rawText
        .replace(/^```json\s*/i, "")
        .replace(/^```\s*/i, "")
        .replace(/\s*```$/i, "")
        .trim();

    if (!cleaned) {
        return {} as T;
    }

    try {
        return JSON.parse(cleaned) as T;
    } catch {
        const start = cleaned.indexOf("{");
        const end = cleaned.lastIndexOf("}");
        if (start !== -1 && end > start) {
            try {
                return JSON.parse(cleaned.slice(start, end + 1)) as T;
            } catch {
                return {} as T;
            }
        }
        return {} as T;
    }
}

/**
 * Цикл формується заново для КОЖНОГО запиту:
 * 1) основна -> (1.5s) -> основна
 * 2) резервна 1 -> резервна 2
 * 3) повернення до основної (фінальна спроба)
 */
function buildModelCycle(
    primary: string
): Array<{ model: string; delayBeforeMs: number }> {
    const cycle: Array<{ model: string; delayBeforeMs: number }> = [
        { model: primary, delayBeforeMs: 0 },
        { model: primary, delayBeforeMs: RETRY_DELAY_MS },
    ];

    for (const backup of [BACKUP_MODEL_1, BACKUP_MODEL_2]) {
        if (backup && backup !== primary) {
            cycle.push({ model: backup, delayBeforeMs: 0 });
        }
    }

    cycle.push({ model: primary, delayBeforeMs: RETRY_DELAY_MS });
    return cycle;
}

export async function generateGroqText(
    systemInstruction: string,
    userPrompt: string,
    history: ChatTurn[] = [],
    jsonMode = false
): Promise<string> {
    if (!groq) {
        throw new Error(FRIENDLY_OVERLOAD_ERROR);
    }

    const messages: Array<{
        role: "system" | "user" | "assistant";
        content: string;
    }> = [
            { role: "system", content: systemInstruction },
            ...history.slice(-10).map((h) => ({
                role: h.role === "assistant" ? ("assistant" as const) : ("user" as const),
                content: h.content,
            })),
            { role: "user", content: userPrompt },
        ];

    const completion = await groq.chat.completions.create({
        model: GROQ_FALLBACK_MODEL,
        temperature: jsonMode ? 0 : 0.15,
        messages,
        ...(jsonMode ? { response_format: { type: "json_object" as const } } : {}),
    });

    const text = completion.choices?.[0]?.message?.content?.trim() ?? "";
    if (!text) {
        throw new Error(FRIENDLY_OVERLOAD_ERROR);
    }
    return text;
}

async function runWithModelCycle<T>(params: {
    primaryModel: string;
    systemInstruction: string;
    historyForGroq?: ChatTurn[];
    promptForGroq?: string;
    jsonMode?: boolean;
    deadlineAt?: number;
    fn: (client: GoogleGenAI, model: string) => Promise<T>;
    parseGroq?: (text: string) => T;
}): Promise<{ result: T; usedFallback: boolean; modelUsed: string }> {
    const {
        primaryModel,
        systemInstruction,
        historyForGroq = [],
        promptForGroq,
        jsonMode = false,
        deadlineAt,
        fn,
        parseGroq,
    } = params;

    const cycle = buildModelCycle(primaryModel);
    let lastError: unknown;
    let geminiExhaustedByTransient = false;

    if (ai) {
        for (let i = 0; i < cycle.length; i++) {
            const { model, delayBeforeMs } = cycle[i];
            if (delayBeforeMs > 0) {
                const remainingMs = deadlineAt ? deadlineAt - Date.now() : delayBeforeMs;
                if (remainingMs <= 400) {
                    break;
                }
                await sleep(Math.min(delayBeforeMs, Math.max(0, remainingMs - 200)));
            }

            try {
                const result = await fn(ai, model);
                return {
                    result,
                    usedFallback: model !== primaryModel,
                    modelUsed: model,
                };
            } catch (err) {
                lastError = err;
                if (!isRetryableError(err)) {
                    throw err;
                }
                geminiExhaustedByTransient = true;
                console.warn(
                    `[llm] Спроба ${i + 1}/${cycle.length} (${model}) не вдалась через перегруз, йду далі...`
                );
            }
        }
    } else {
        geminiExhaustedByTransient = true;
    }

    const canTryGroq =
        geminiExhaustedByTransient &&
        groq &&
        promptForGroq &&
        (!deadlineAt || deadlineAt - Date.now() > 1500);

    if (canTryGroq) {
        try {
            const groqText = await generateGroqText(
                systemInstruction,
                promptForGroq,
                historyForGroq,
                jsonMode
            );
            const parsed = parseGroq ? parseGroq(groqText) : (groqText as unknown as T);
            return {
                result: parsed,
                usedFallback: true,
                modelUsed: GROQ_FALLBACK_MODEL,
            };
        } catch (groqErr) {
            console.error("[llm] Groq fallback також не вдався:", groqErr);
        }
    }

    console.error("[llm] Увесь цикл спроб вичерпано:", lastError);
    throw new Error(FRIENDLY_OVERLOAD_ERROR);
}

export async function getEmbedding(text: string): Promise<number[]> {
    if (!ai) return [];
    const trimmed = text.slice(0, 7000).trim();
    if (!trimmed) return [];

    try {
        const res = await ai.models.embedContent({
            model: EMBED_MODEL,
            contents: trimmed,
            config: { outputDimensionality: 768 },
        });
        return res.embeddings?.[0]?.values ?? [];
    } catch (err) {
        console.warn(
            "[llm] Embedding недоступний (ліміт/429 або мережа), повертаю порожній вектор:",
            err instanceof Error ? err.message : String(err)
        );
        return [];
    }
}

export async function generateText(
    systemInstruction: string,
    userPrompt: string,
    options?: { strong?: boolean; temperature?: number; history?: ChatTurn[] }
): Promise<string> {
    const primaryModel = options?.strong ? STRONG_MODEL : FAST_MODEL;
    const temperature = options?.temperature ?? 0.15;
    const history = options?.history ?? [];

    const contents: Content[] = [
        ...history.map((h) => ({
            role: h.role === "assistant" ? "model" : "user",
            parts: [{ text: h.content }],
        })),
        { role: "user", parts: [{ text: userPrompt }] },
    ];

    const { result } = await runWithModelCycle({
        primaryModel,
        systemInstruction,
        historyForGroq: history,
        promptForGroq: userPrompt,
        fn: async (client, model) => {
            const res = await client.models.generateContent({
                model,
                contents,
                config: { systemInstruction, temperature },
            });
            return res.text ?? "";
        },
    });

    return result;
}

export async function generateJson<T>(
    systemInstruction: string,
    userPrompt: string,
    options?: { strong?: boolean }
): Promise<T> {
    const primaryModel = options?.strong ? STRONG_MODEL : FAST_MODEL;

    const { result } = await runWithModelCycle({
        primaryModel,
        systemInstruction,
        promptForGroq: `${userPrompt}\n\nПоверни ТІЛЬКИ валідний JSON-об'єкт.`,
        jsonMode: true,
        fn: async (client, model) => {
            const res = await client.models.generateContent({
                model,
                contents: userPrompt,
                config: {
                    systemInstruction,
                    temperature: 0,
                    responseMimeType: "application/json",
                },
            });
            return parseJsonSafe<T>(res.text ?? "{}");
        },
        parseGroq: (text) => parseJsonSafe<T>(text),
    });

    return result;
}

export type ToolExecutor = (
    name: string,
    args: Record<string, unknown>
) => Promise<Record<string, unknown>>;

export type AgentRunResult = {
    text: string;
    usedFallback: boolean;
    modelUsed: string;
    timedOut: boolean;
    toolTrace: Array<{ name: string; args: Record<string, unknown>; cached?: boolean }>;
};

/**
 * Автономний агентний цикл з Function Calling, контролем дедлайну
 * і ротацією моделей Gemini + Groq fallback.
 */
export async function runAgentLoop(params: {
    systemInstruction: string;
    history: ChatTurn[];
    userMessage: string;
    attachments?: InlineAttachment[];
    tools: FunctionDeclaration[];
    executeTool: ToolExecutor;
    maxIterations?: number;
    maxWallTimeMs?: number;
    strong?: boolean;
}): Promise<AgentRunResult> {
    const {
        systemInstruction,
        history,
        userMessage,
        attachments = [],
        tools,
        executeTool,
        maxIterations = 6,
        maxWallTimeMs = DEFAULT_MAX_WALL_TIME_MS,
        strong = true,
    } = params;

    const primaryModel = strong ? STRONG_MODEL : FAST_MODEL;
    const deadlineAt = Date.now() + maxWallTimeMs;
    const toolTrace: Array<{
        name: string;
        args: Record<string, unknown>;
        cached?: boolean;
    }> = [];
    const toolCache = new Map<string, Record<string, unknown>>();
    let usedFallback = false;
    let modelUsed = primaryModel;
    let timedOut = false;

    const userParts: Part[] = [{ text: userMessage }];
    for (const att of attachments) {
        if (att.base64Data && att.mimeType) {
            userParts.push({
                inlineData: {
                    mimeType: att.mimeType,
                    data: att.base64Data,
                },
            });
        }
    }

    const contents: Content[] = [
        ...history.slice(-12).map((h) => ({
            role: h.role === "assistant" ? "model" : "user",
            parts: [{ text: h.content }],
        })),
        { role: "user", parts: userParts },
    ];

    const buildGroqFallbackPrompt = () => {
        const traceSummary =
            toolTrace.length > 0
                ? `\n\nВиконані інструменти та результати:\n${toolTrace
                    .map((t) => {
                        const key = `${t.name}:${JSON.stringify(t.args)}`;
                        const cached = toolCache.get(key);
                        return `- ${t.name}(${JSON.stringify(t.args)}): ${JSON.stringify(cached ?? {}).slice(0, 1500)}`;
                    })
                    .join("\n")}`
                : "";
        return `${userMessage}${traceSummary}`;
    };

    for (let step = 0; step < maxIterations; step++) {
        if (Date.now() >= deadlineAt) {
            timedOut = true;
            break;
        }

        const stepOutcome = await runWithModelCycle({
            primaryModel,
            systemInstruction,
            historyForGroq: history,
            promptForGroq: buildGroqFallbackPrompt(),
            deadlineAt,
            fn: (client, model) =>
                client.models.generateContent({
                    model,
                    contents,
                    config: {
                        systemInstruction,
                        temperature: 0.15,
                        tools: [{ functionDeclarations: tools }],
                    },
                }),
            parseGroq: (text) =>
            ({ text, functionCalls: [] } as unknown as Awaited<
                ReturnType<GoogleGenAI["models"]["generateContent"]>
            >),
        });

        if (stepOutcome.usedFallback) usedFallback = true;
        modelUsed = stepOutcome.modelUsed;

        const response = stepOutcome.result;
        const functionCalls = response.functionCalls;

        if (!functionCalls || functionCalls.length === 0) {
            return {
                text: response.text ?? "",
                usedFallback,
                modelUsed,
                timedOut,
                toolTrace,
            };
        }

        const candidateContent = response.candidates?.[0]?.content;
        if (candidateContent) {
            contents.push(candidateContent);
        }

        const responseParts: Part[] = await Promise.all(
            functionCalls.map(async (call) => {
                const toolName = call.name ?? "";
                const toolArgs = (call.args ?? {}) as Record<string, unknown>;
                const cacheKey = `${toolName}:${JSON.stringify(toolArgs)}`;

                let result: Record<string, unknown>;
                let cached = false;
                if (toolCache.has(cacheKey)) {
                    result = toolCache.get(cacheKey)!;
                    cached = true;
                } else {
                    try {
                        result = await executeTool(toolName, toolArgs);
                    } catch (e) {
                        result = {
                            error:
                                e instanceof Error ? e.message : "Помилка виконання інструмента",
                        };
                    }
                    toolCache.set(cacheKey, result);
                }

                toolTrace.push({ name: toolName, args: toolArgs, cached });

                return {
                    functionResponse: {
                        name: toolName,
                        response: result,
                    },
                };
            })
        );

        contents.push({ role: "user", parts: responseParts });
    }

    const finalOutcome = await runWithModelCycle({
        primaryModel,
        systemInstruction,
        historyForGroq: history,
        promptForGroq: buildGroqFallbackPrompt(),
        deadlineAt: Date.now() + 12_000,
        fn: (client, model) =>
            client.models.generateContent({
                model,
                contents: [
                    ...contents,
                    {
                        role: "user",
                        parts: [
                            {
                                text: "Сформуй фінальну структуровану відповідь на основі вже зібраних даних та чітко вкажи, якщо якихось норм чи документів бракує.",
                            },
                        ],
                    },
                ],
                config: { systemInstruction, temperature: 0.15 },
            }),
        parseGroq: (text) =>
        ({ text } as unknown as Awaited<
            ReturnType<GoogleGenAI["models"]["generateContent"]>
        >),
    });

    if (finalOutcome.usedFallback) usedFallback = true;
    modelUsed = finalOutcome.modelUsed;

    return {
        text: finalOutcome.result.text ?? "",
        usedFallback,
        modelUsed,
        timedOut,
        toolTrace,
    };
}