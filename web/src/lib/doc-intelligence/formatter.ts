import {
    AlignmentType,
    Document,
    Footer,
    Packer,
    PageNumber,
    PageOrientation,
    Paragraph,
    TextRun,
} from "docx";
import type {
    DocumentContent,
    LawyerStyleProfile,
    RuntimeProfile,
} from "./types";

type FormattingRules = RuntimeProfile["formatting_rules"];

// 1 мм = 56.6929 twips; 1 см = 566.929 twips; 1 pt = 2 half-points
const mmToTwips = (mm: number) => Math.round(mm * 56.6929);
const cmToTwips = (cm: number) => Math.round(cm * 566.929);
const ptToHalfPt = (pt: number) => Math.round(pt * 2);

/**
 * Об'єднує правила оформлення з пріоритетом:
 * профіль документа -> побажання/стиль адвоката (якщо передано).
 */
export function resolveEffectiveFormatting(
    profile: RuntimeProfile,
    lawyerStyle?: LawyerStyleProfile | null
): FormattingRules {
    const base = profile.formatting_rules;
    const override = lawyerStyle?.formatting_override;
    if (!override) return base;

    return {
        ...base,
        ...override,
        margins_mm: {
            ...base.margins_mm,
            ...(override.margins_mm ?? {}),
        },
    };
}

function mapAlignment(alignment: FormattingRules["alignment"]) {
    if (alignment === "center") return AlignmentType.CENTER;
    if (alignment === "left") return AlignmentType.LEFT;
    return AlignmentType.BOTH;
}

/**
 * Генерує готовий редагований файл .docx (Uint8Array / Buffer).
 */
export async function buildDocxBuffer(
    content: DocumentContent,
    rules: FormattingRules
): Promise<Uint8Array> {
    const font = rules.font_family || "Times New Roman";
    const size = ptToHalfPt(rules.font_size_pt || 14);
    const line = Math.round((rules.line_spacing || 1.15) * 240);
    const indent = cmToTwips(rules.paragraph_indent_cm ?? 1.25);
    const bodyAlign = mapAlignment(rules.alignment);

    const children: Paragraph[] = [];

    // 1. Шапка (адресат, учасники, реквізити) — праворуч з відступом
    for (const hLine of content.header_lines) {
        children.push(
            new Paragraph({
                indent: { left: mmToTwips(80) },
                spacing: { after: 60, line },
                children: [new TextRun({ text: hLine, font, size: ptToHalfPt(12) })],
            })
        );
    }

    // 2. Назва документа
    children.push(
        new Paragraph({
            alignment: AlignmentType.CENTER,
            spacing: { before: 280, after: content.subtitle ? 80 : 200, line },
            children: [new TextRun({ text: content.title, font, size, bold: true })],
        })
    );

    if (content.subtitle) {
        children.push(
            new Paragraph({
                alignment: AlignmentType.CENTER,
                spacing: { after: 200, line },
                children: [
                    new TextRun({ text: content.subtitle, font, size, italics: true }),
                ],
            })
        );
    }

    // 3. Основні розділи
    for (const section of content.sections) {
        if (section.heading) {
            children.push(
                new Paragraph({
                    alignment: AlignmentType.CENTER,
                    spacing: { before: 200, after: 100, line },
                    children: [
                        new TextRun({ text: section.heading, font, size, bold: true }),
                    ],
                })
            );
        }

        for (const para of section.paragraphs) {
            children.push(
                new Paragraph({
                    alignment: bodyAlign,
                    indent: { firstLine: indent },
                    spacing: { after: 100, line },
                    children: [new TextRun({ text: para, font, size })],
                })
            );
        }
    }

    // 4. Прохальна частина / вимоги
    if (content.claims.length > 0) {
        children.push(
            new Paragraph({
                alignment: AlignmentType.CENTER,
                spacing: { before: 200, after: 120, line },
                children: [new TextRun({ text: "ПРОШУ:", font, size, bold: true })],
            })
        );

        content.claims.forEach((claim, i) => {
            children.push(
                new Paragraph({
                    alignment: bodyAlign,
                    indent: { firstLine: indent },
                    spacing: { after: 80, line },
                    children: [new TextRun({ text: `${i + 1}. ${claim}`, font, size })],
                })
            );
        });
    }

    // 5. Додатки
    if (content.attachments_list.length > 0) {
        children.push(
            new Paragraph({
                alignment: AlignmentType.LEFT,
                spacing: { before: 220, after: 100, line },
                children: [new TextRun({ text: "Додатки:", font, size, bold: true })],
            })
        );

        content.attachments_list.forEach((item, i) => {
            const text = /^\d+\./.test(item.trim()) ? item : `${i + 1}. ${item}`;
            children.push(
                new Paragraph({
                    alignment: AlignmentType.LEFT,
                    indent: { left: mmToTwips(8) },
                    spacing: { after: 60, line },
                    children: [new TextRun({ text, font, size: ptToHalfPt(12) })],
                })
            );
        });
    }

    // 6. Дата та підпис
    children.push(
        new Paragraph({
            spacing: { before: 320, after: 60, line },
            children: [
                new TextRun({
                    text: `${content.signature_block.date_place ?? "«___» _________ 202_ р."}`,
                    font,
                    size,
                }),
            ],
        })
    );

    children.push(
        new Paragraph({
            alignment: AlignmentType.RIGHT,
            spacing: { before: 120, line },
            children: [
                new TextRun({
                    text: `${content.signature_block.role_label} _______________ ${content.signature_block.name}`,
                    font,
                    size,
                }),
            ],
        })
    );

    const doc = new Document({
        sections: [
            {
                properties: {
                    page: {
                        size: {
                            orientation:
                                rules.orientation === "landscape"
                                    ? PageOrientation.LANDSCAPE
                                    : PageOrientation.PORTRAIT,
                            width: mmToTwips(210),
                            height: mmToTwips(297),
                        },
                        margin: {
                            top: mmToTwips(rules.margins_mm.top),
                            right: mmToTwips(rules.margins_mm.right),
                            bottom: mmToTwips(rules.margins_mm.bottom),
                            left: mmToTwips(rules.margins_mm.left),
                        },
                    },
                },
                footers: rules.page_numbering
                    ? {
                        default: new Footer({
                            children: [
                                new Paragraph({
                                    alignment: AlignmentType.CENTER,
                                    children: [
                                        new TextRun({
                                            children: [PageNumber.CURRENT],
                                            font,
                                            size: ptToHalfPt(10),
                                        }),
                                    ],
                                }),
                            ],
                        }),
                    }
                    : undefined,
                children,
            },
        ],
    });

    const buffer = await Packer.toBuffer(doc);
    return new Uint8Array(buffer);
}

function escapeHtml(text: string): string {
    return text
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;");
}

/**
 * Генерує чистий HTML для миттєвого перегляду та збереження в PDF через друк браузера
 * (працює без серверних бінарників і відповідає лімітам Vercel Free Tier).
 */
export function renderDocumentToPrintHtml(
    content: DocumentContent,
    rules: FormattingRules
): string {
    const { top, right, bottom, left } = rules.margins_mm;
    const headerHtml = content.header_lines
        .map((l) => `<p class="hdr">${escapeHtml(l)}</p>`)
        .join("\n");

    const sectionsHtml = content.sections
        .map((s) => {
            const heading = s.heading
                ? `<h2>${escapeHtml(s.heading)}</h2>`
                : "";
            const paras = s.paragraphs
                .map((p) => `<p class="body">${escapeHtml(p)}</p>`)
                .join("\n");
            return `${heading}\n${paras}`;
        })
        .join("\n");

    const claimsHtml =
        content.claims.length > 0
            ? `<h2>ПРОШУ:</h2>` +
            content.claims
                .map(
                    (c, i) => `<p class="body">${i + 1}. ${escapeHtml(c)}</p>`
                )
                .join("\n")
            : "";

    const attachmentsHtml =
        content.attachments_list.length > 0
            ? `<h3 class="att-title">Додатки:</h3>` +
            content.attachments_list
                .map((a, i) => {
                    const label = /^\d+\./.test(a.trim()) ? a : `${i + 1}. ${a}`;
                    return `<p class="att">${escapeHtml(label)}</p>`;
                })
                .join("\n")
            : "";

    return `<!doctype html>
<html lang="uk">
<head>
<meta charset="utf-8" />
<title>${escapeHtml(content.title)}</title>
<style>
  @page {
    size: A4 ${rules.orientation};
    margin: ${top}mm ${right}mm ${bottom}mm ${left}mm;
  }
  body {
    font-family: "${escapeHtml(rules.font_family)}", "Times New Roman", serif;
    font-size: ${rules.font_size_pt}pt;
    line-height: ${rules.line_spacing};
    color: #000;
    margin: 0;
  }
  .hdr { margin: 0 0 4pt 80mm; font-size: 12pt; }
  h1 { text-align: center; font-size: ${rules.font_size_pt}pt; margin: 18pt 0 8pt; }
  .subtitle { text-align: center; font-style: italic; margin: 0 0 12pt; }
  h2 { text-align: center; font-size: ${rules.font_size_pt}pt; margin: 14pt 0 6pt; }
  .body { text-align: ${rules.alignment}; text-indent: ${rules.paragraph_indent_cm}cm; margin: 0 0 6pt; }
  .att-title { font-size: ${rules.font_size_pt}pt; margin: 14pt 0 6pt; }
  .att { margin: 0 0 4pt 8mm; font-size: 12pt; }
  .sig-date { margin-top: 24pt; }
  .sig-line { text-align: right; margin-top: 12pt; }
</style>
</head>
<body>
  ${headerHtml}
  <h1>${escapeHtml(content.title)}</h1>
  ${content.subtitle ? `<p class="subtitle">${escapeHtml(content.subtitle)}</p>` : ""}
  ${sectionsHtml}
  ${claimsHtml}
  ${attachmentsHtml}
  <p class="sig-date">${escapeHtml(content.signature_block.date_place ?? "«___» _________ 202_ р.")}</p>
  <p class="sig-line">${escapeHtml(content.signature_block.role_label)} _______________ ${escapeHtml(content.signature_block.name)}</p>
</body>
</html>`;
}