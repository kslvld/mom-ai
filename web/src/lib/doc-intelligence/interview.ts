import { generateJson } from "@/lib/llm";
import type {
    KnownFact,
    OpenQuestion,
    RuntimeProfile,
} from "./types";

/**
 * Детерміновано визначає, яких обов'язкових/умовних даних бракує,
 * не ставлячи запитання повторно для вже відомих полів.
 */
export function buildOpenQuestions(
    profile: RuntimeProfile,
    knownData: Record<string, KnownFact>,
    maxQuestions = 5
): OpenQuestion[] {
    const missing = profile.required_inputs.filter(
        (inp) => !knownData[inp.key]?.value?.trim()
    );

    // Спочатку обов'язкові, потім умовні; опціональні не спамимо
    const prioritized = [
        ...missing.filter((m) => m.criticality === "mandatory"),
        ...missing.filter((m) => m.criticality === "conditional"),
    ];

    return prioritized.slice(0, maxQuestions).map((item) => ({
        key: item.key,
        question: item.label,
        importance: item.criticality,
        reason: item.reason,
        asked: true,
        resolved: false,
    }));
}

export function hasMissingMandatoryInputs(
    profile: RuntimeProfile,
    knownData: Record<string, KnownFact>
): boolean {
    return profile.required_inputs.some(
        (inp) =>
            inp.criticality === "mandatory" && !knownData[inp.key]?.value?.trim()
    );
}

const ANSWER_PARSER_PROMPT = `Ти — модуль розбору відповідей адвоката системи Your Eye.
Користувач відповів у довільній формі на уточнювальні запитання для підготовки юридичного документа.
Витягни значення для відповідних ключів із <OPEN_QUESTIONS> і поверни ТІЛЬКИ JSON:
{
  "answers": {
    "field_key": "точне значення, яке повідомив адвокат"
  }
}
Якщо відповідь не містить даних для якогось ключа — НЕ включай його і нічого не вигадуй.`;

/**
 * Розбирає вільну відповідь адвоката та оновлює knownData.
 */
export async function parseLawyerAnswers(
    userMessage: string,
    openQuestions: OpenQuestion[],
    existingKnown: Record<string, KnownFact>
): Promise<{
    updatedKnown: Record<string, KnownFact>;
    stillOpen: OpenQuestion[];
}> {
    if (openQuestions.length === 0) {
        return { updatedKnown: existingKnown, stillOpen: [] };
    }

    const prompt = `<OPEN_QUESTIONS>
${JSON.stringify(openQuestions, null, 2)}
</OPEN_QUESTIONS>

Відповідь адвоката:
${userMessage}`;

    const raw = await generateJson<{ answers?: Record<string, string> }>(
        ANSWER_PARSER_PROMPT,
        prompt
    );

    const updatedKnown: Record<string, KnownFact> = { ...existingKnown };
    const answers = raw.answers ?? {};

    for (const [key, val] of Object.entries(answers)) {
        const clean = String(val ?? "").trim();
        if (clean) {
            updatedKnown[key] = {
                value: clean,
                source: "відповідь адвоката",
                confidence: "high",
                verified_by_lawyer: true,
            };
        }
    }

    const stillOpen = openQuestions
        .map((q) => ({
            ...q,
            resolved: Boolean(updatedKnown[q.key]?.value?.trim()),
        }))
        .filter((q) => !q.resolved);

    return { updatedKnown, stillOpen };
}