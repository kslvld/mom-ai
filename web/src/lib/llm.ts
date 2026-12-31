import {
    GoogleGenAI,
    type Content,
    type FunctionDeclaration,
    type Part,
} from "@google/genai";

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY! });

// Можна перевизначити в web/.env.local без змін коду
export const FAST_MODEL =
    process.env.GEMINI_FAST_MODEL || "gemini-3.5-flash-lite";
export const STRONG_MODEL =
    process.env.GEMINI_STRONG_MODEL || "gemini-3.5-flash-lite";
export const BACKUP_MODEL_1 =
    process.env.GEMINI_BACKUP_MODEL_1 || "gemini-2.5-flash-lite";
export const BACKUP_MODEL_2 =
    process.env.GEMINI_BACKUP_MODEL_2 || "gemini-2.5-flash";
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

function sleep(ms: number) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRetryableError(err: unknown): boolean {
    const msg = err instanceof Error ? err.message : String(err);
    return (
        msg.includes("429") ||
        msg.includes("RESOURCE_EXHAUSTED") ||
        msg.includes("quota") ||
        msg.includes("503") ||
        msg.includes("UNAVAILABLE") ||
        msg.includes("high demand") ||
        msg.includes("overloaded") ||
        msg.includes("500") ||
        msg.includes("INTERNAL")
    );
}

/**
 * Цикл формується заново для КОЖНОГО запиту:
 * 1) основна -> (1.5s) -> основна
 * 2) резервна 1 -> резервна 2
 * 3) повернення до основної (фінальна спроба)
 *
 * Після успішної відповіді будь-якої резервної моделі наступний запит
 * автоматично знову починається з основної.
 */
function buildModelCycle(
    primary: string
): Array<{ model: string; delayBeforeMs: number }> {
    const cycle: Array<{ model: string; delayBeforeMs: number }> = [
        { model: primary, delayBeforeMs: 0 },
        { model: primary, delayBeforeMs: 1500 },
    ];

    for (const backup of [BACKUP_MODEL_1, BACKUP_MODEL_2]) {
        if (backup && backup !== primary) {
            cycle.push({ model: backup, delayBeforeMs: 0 });
        }
    }

    cycle.push({ model: primary, delayBeforeMs: 1500 });
    return cycle;
}

async function runWithModelCycle<T>(
    primaryModel: string,
    fn: (model: string) => Promise<T>
): Promise<{ result: T; usedFallback: boolean }> {
    const cycle = buildModelCycle(primaryModel);
    let lastError: unknown;

    for (let i = 0; i < cycle.length; i++) {
        const { model, delayBeforeMs } = cycle[i];
        if (delayBeforeMs > 0) {
            await sleep(delayBeforeMs);
        }

        try {
            const result = await fn(model);
            return { result, usedFallback: model !== primaryModel };
        } catch (err) {
            lastError = err;
            if (!isRetryableError(err)) {
                // Якщо це не перегруз (наприклад, невірний ключ) — не ганяємо цикл
                throw err;
            }
            console.warn(
                `[llm] Спроба ${i + 1}/${cycle.length} (${model}) не вдалась через перегруз, йду далі...`
            );
        }
    }

    console.error("[llm] Увесь цикл спроб вичерпано:", lastError);
    throw new Error(FRIENDLY_OVERLOAD_ERROR);
}

export async function getEmbedding(text: string): Promise<number[]> {
    try {
        const res = await ai.models.embedContent({
            model: EMBED_MODEL,
            contents: text.slice(0, 7000),
            config: { outputDimensionality: 768 },
        });
        return res.embeddings?.[0]?.values ?? [];
    } catch (err) {
        console.warn("[llm] Embedding недоступний (ліміт/429), повертаю порожній вектор");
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

    const { result } = await runWithModelCycle(primaryModel, async (model) => {
        const res = await ai.models.generateContent({
            model,
            contents,
            config: { systemInstruction, temperature },
        });
        return res.text ?? "";
    });

    return result;
}

export async function generateJson<T>(
    systemInstruction: string,
    userPrompt: string,
    options?: { strong?: boolean }
): Promise<T> {
    const primaryModel = options?.strong ? STRONG_MODEL : FAST_MODEL;

    const { result } = await runWithModelCycle(primaryModel, async (model) => {
        const res = await ai.models.generateContent({
            model,
            contents: userPrompt,
            config: {
                systemInstruction,
                temperature: 0,
                responseMimeType: "application/json",
            },
        });
        return JSON.parse(res.text ?? "{}") as T;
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
    toolTrace: Array<{ name: string; args: Record<string, unknown> }>;
};

/**
 * Автономний агентний цикл з Function Calling і ротацією моделей Gemini при 503/429.
 */
export async function runAgentLoop(params: {
    systemInstruction: string;
    history: ChatTurn[];
    userMessage: string;
    attachments?: InlineAttachment[];
    tools: FunctionDeclaration[];
    executeTool: ToolExecutor;
    maxIterations?: number;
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
        strong = true,
    } = params;

    const primaryModel = strong ? STRONG_MODEL : FAST_MODEL;
    const toolTrace: Array<{ name: string; args: Record<string, unknown> }> = [];
    let usedFallback = false;

    const userParts: Part[] = [{ text: userMessage }];
    for (const att of attachments) {
        userParts.push({
            inlineData: {
                mimeType: att.mimeType,
                data: att.base64Data,
            },
        });
    }

    const contents: Content[] = [
        ...history.slice(-12).map((h) => ({
            role: h.role === "assistant" ? "model" : "user",
            parts: [{ text: h.content }],
        })),
        { role: "user", parts: userParts },
    ];

    for (let step = 0; step < maxIterations; step++) {
        const stepOutcome = await runWithModelCycle(primaryModel, (model) =>
            ai.models.generateContent({
                model,
                contents,
                config: {
                    systemInstruction,
                    temperature: 0.15,
                    tools: [{ functionDeclarations: tools }],
                },
            })
        );

        if (stepOutcome.usedFallback) usedFallback = true;

        const response = stepOutcome.result;
        const functionCalls = response.functionCalls;

        if (!functionCalls || functionCalls.length === 0) {
            return {
                text: response.text ?? "",
                usedFallback,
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
                toolTrace.push({ name: toolName, args: toolArgs });

                let result: Record<string, unknown>;
                try {
                    result = await executeTool(toolName, toolArgs);
                } catch (e) {
                    result = {
                        error:
                            e instanceof Error ? e.message : "Помилка виконання інструмента",
                    };
                }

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

    const finalOutcome = await runWithModelCycle(primaryModel, (model) =>
        ai.models.generateContent({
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
        })
    );

    if (finalOutcome.usedFallback) usedFallback = true;

    return {
        text: finalOutcome.result.text ?? "",
        usedFallback,
        toolTrace,
    };
}