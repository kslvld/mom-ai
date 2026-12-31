import { NextResponse } from "next/server";
import Groq from "groq-sdk";

const groq = new Groq({ apiKey: process.env.GROQ_API_KEY! });

export async function POST(req: Request) {
    try {
        const form = await req.formData();
        const audio = form.get("file") as File | null;
        if (!audio) {
            return NextResponse.json({ error: "Не передано аудіофайл" }, { status: 400 });
        }

        const transcription = await groq.audio.transcriptions.create({
            file: audio,
            model: "whisper-large-v3",
            language: "uk",
            response_format: "text",
        });

        return NextResponse.json({ text: String(transcription ?? "").trim() });
    } catch (err: unknown) {
        const message = err instanceof Error ? err.message : "Помилка транскрибації аудіо";
        return NextResponse.json({ error: message }, { status: 500 });
    }
}