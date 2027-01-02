import { generateJson } from "@/lib/llm";
import {
    DocumentContentSchema,
    type AttachmentPlan,
    type DocumentContent,
    type KnownFact,
    type LawyerStyleProfile,
    type RuntimeProfile,
} from "./types";

const GENERATOR_PROMPT = `Ти — Document Generator системи Your Eye (професійний юридичний помічник адвоката в Україні).
Сформуй повний структурований проєкт документа у форматі JSON строго за схемою:
{
  "header_lines": ["Кому / адресат", "Учасники справи / заявник / представник", "Реквізити"],
  "title": "НАЗВА ДОКУМЕНТА",
  "subtitle": null,
  "sections": [
    {
      "key": "facts | legal_grounds | reasoning | ...",
      "heading": "Заголовок розділу або null",
      "paragraphs": ["Абзац 1...", "Абзац 2..."]
    }
  ],
  "claims": ["Пункт 1 прохальної частини / вимог", "Пункт 2..."],
  "attachments_list": ["1. Копія ... (X арк.)", "2. Ордер на надання правничої допомоги..."],
  "signature_block": {
    "date_place": "«___» _________ 202_ р.",
    "role_label": "Адвокат",
    "name": "[ЗАПОВНИТИ: ПІБ]"
  },
  "placeholders_remaining": ["Перелік усіх полів, де лишився маркер [ЗАПОВНИТИ: ...]"]
}

ЖОРСТКІ ПРАВИЛА:
1. Використовуй ВИКЛЮЧНО факти з <KNOWN_DATA> та норми з <RUNTIME_PROFILE.governing_acts>. Не вигадуй дат, сум, ПІБ, номерів справ чи статей.
2. Якщо якогось критичного факту бракує — постав помітний маркер [ЗАПОВНИТИ: що саме потрібно] і додай його в "placeholders_remaining".
3. ЗАКОН ЗАВЖДИ МАЄ ПРІОРИТЕТ НАД ШАБЛОНОМ: якщо передано <LAWYER_STYLE>, використовуй манеру викладу, звороти й тон адвоката, але ніколи не копіюй помилкові чи застарілі норми.
4. Пиши точною, професійною українською юридичною мовою, без води, русизмів та розмовних зворотів.
5. У "attachments_list" включай ТІЛЬКИ конкретні, реально названі документи з <ATTACHMENT_PLAN> (наприклад: копія свідоцтва про право на заняття адвокатською діяльністю, ордер, копія паспорта тощо). Категорично ЗАБОРОНЕНО додавати порожні рядки-заглушки на кшталт "Додаток 3: [ЗАПОВНИТИ: Опис додатку 3]" або "Додаток 4".`;

function sanitizeAttachmentsList(items: string[]): string[] {
    return items
        .map((item) => item.trim())
        .filter((item) => {
            if (!item) return false;
            const isPlaceholderAttachment =
                /^(додаток\s*\d+\s*:?\s*)?\[заповнити[^\]]*\]$/i.test(item) ||
                /^додаток\s*\d+\s*:\s*\[заповнити/i.test(item);
            return !isPlaceholderAttachment;
        });
}

function findRemainingPlaceholders(content: DocumentContent): string[] {
    const allText = [
        ...content.header_lines,
        content.title,
        content.subtitle ?? "",
        ...content.sections.flatMap((s) => [s.heading ?? "", ...s.paragraphs]),
        ...content.claims,
        ...content.attachments_list,
        content.signature_block.date_place ?? "",
        content.signature_block.name,
    ].join("\n");

    const regex = /\[ЗАПОВНИТИ[^\]]*\]/g;
    const matches = allText.match(regex) ?? [];
    return Array.from(new Set(matches));
}

export async function generateDocumentContent(params: {
    profile: RuntimeProfile;
    knownData: Record<string, KnownFact>;
    attachmentPlan: AttachmentPlan;
    userInstructions?: string;
    lawyerStyle?: LawyerStyleProfile | null;
}): Promise<DocumentContent> {
    const { profile, knownData, attachmentPlan, userInstructions, lawyerStyle } =
        params;

    const userPrompt = [
        `<RUNTIME_PROFILE>\n${JSON.stringify(profile, null, 2)}\n</RUNTIME_PROFILE>`,
        `<KNOWN_DATA>\n${JSON.stringify(knownData, null, 2)}\n</KNOWN_DATA>`,
        `<ATTACHMENT_PLAN>\n${JSON.stringify(attachmentPlan, null, 2)}\n</ATTACHMENT_PLAN>`,
        lawyerStyle
            ? `<LAWYER_STYLE>\n${JSON.stringify(lawyerStyle, null, 2)}\n</LAWYER_STYLE>`
            : "",
        userInstructions
            ? `<LAWYER_INSTRUCTIONS>\n${userInstructions}\n</LAWYER_INSTRUCTIONS>`
            : "",
    ]
        .filter(Boolean)
        .join("\n\n");

    const raw = await generateJson<unknown>(GENERATOR_PROMPT, userPrompt);
    const parsed = DocumentContentSchema.parse(raw);
    const cleanedAttachments = sanitizeAttachmentsList(parsed.attachments_list);
    const normalized: DocumentContent = {
        ...parsed,
        attachments_list: cleanedAttachments,
        signature_block: {
            ...parsed.signature_block,
            role_label: parsed.signature_block.role_label?.trim() || "Адвокат",
        },
    };

    const detectedPlaceholders = findRemainingPlaceholders(normalized);
    return {
        ...normalized,
        placeholders_remaining: detectedPlaceholders,
    };
}