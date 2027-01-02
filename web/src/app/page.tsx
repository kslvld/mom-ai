"use client";

import React, { useState, useRef, useEffect } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  Plus,
  FolderPlus,
  FolderOpen,
  Calendar,
  Newspaper,
  MessageSquare,
  Send,
  Paperclip,
  Image as ImageIcon,
  Mic,
  Square,
  Scale,
  ExternalLink,
  PanelLeftClose,
  PanelLeftOpen,
  Loader2,
  Trash2,
  X,
  Wrench,
  Gavel,
  Upload,
  CheckCircle2,
  Clock,
  FileText,
  Download,
  Printer,
  AlertTriangle,
  Globe,
  BookTemplate,
} from "lucide-react";

type Citation = {
  title: string;
  article: string;
  valid_from: string;
  valid_to: string | null;
  source_url: string | null;
};

type CourtCitation = {
  court: string;
  case_number: string;
  decision_date: string | null;
  title: string;
  status: string;
  source_url: string | null;
};

type ExternalSource = {
  url: string;
  title: string;
};

type CriticalReviewUI = {
  counterSearchStatus?: string;
  uncertaintyNotes?: string[];
};

type ContradictionReportUI = {
  hasContradictions?: boolean;
  contradictions?: Array<{ summary: string }>;
};

type ToolTraceItem = {
  name: string;
  args: Record<string, unknown>;
};

type AttachmentEntryUI = {
  title: string;
  reason: string;
  source_ref?: string | null;
  existing_file_name?: string | null;
  notes?: string | null;
};

type DocumentPayloadUI = {
  draftId: string;
  status: string;
  fromCache: boolean;
  profileTitle: string;
  profileSlug: string;
  docxBase64?: string | null;
  printHtml?: string | null;
  attachmentPlan?: {
    mandatory: AttachmentEntryUI[];
    recommended: AttachmentEntryUI[];
    missing: AttachmentEntryUI[];
    conditional: AttachmentEntryUI[];
  };
  contradictions?: Array<{
    topic: string;
    source_a: string;
    value_a: string;
    source_b: string;
    value_b: string;
    severity: string;
  }>;
  needsLawyerAttention?: Array<{
    severity: string;
    before?: string | null;
    after?: string | null;
    reason: string;
  }>;
};

type Attachment = {
  mimeType: string;
  base64Data: string;
  fileName: string;
};

type Message = {
  id: string;
  role: "user" | "assistant";
  content: string;
  attachments?: Array<{ fileName?: string; mimeType?: string }>;
  citations?: Citation[];
  courtCitations?: CourtCitation[];
  externalSources?: ExternalSource[];
  criticalReview?: CriticalReviewUI | null;
  contradictionReport?: ContradictionReportUI | null;
  toolTrace?: ToolTraceItem[];
  usedFallback?: boolean;
  docResult?: DocumentPayloadUI;
};

type ChatSummary = {
  id: string;
  case_id: string | null;
  title: string;
  updated_at: string;
};

type DraftSummary = {
  id: string;
  chat_id: string | null;
  case_id?: string | null;
  status: string;
  updated_at: string;
  runtime_profile?: {
    title?: string;
    slug?: string;
  } | null;
};

type CaseRow = {
  id: string;
  title: string;
  category: string | null;
  incident_date: string | null;
  created_at: string;
};

type CaseFileRow = {
  id: string;
  file_name: string;
  doc_type: string | null;
  doc_date: string | null;
  summary: string | null;
};

type TimelineRow = {
  id: number;
  event_date: string | null;
  event_date_raw: string | null;
  title: string;
  details: string | null;
};

type CalendarEvent = {
  id: string;
  case_id: string | null;
  title: string;
  event_at: string;
  notes: string | null;
};

type NewsItem = {
  id: string;
  title: string;
  summary: string;
  category: string | null;
  source_url: string | null;
  published_at: string;
  is_read: boolean;
};

type SyncRunInfo = {
  id: string;
  status: string;
  started_at: string;
  finished_at: string | null;
  summary: string | null;
};

type CaseContradictionItem = {
  id: string;
  topic: string;
  severity: string;
  summary: string;
  source_a: string | null;
  value_a: string | null;
  source_b: string | null;
  value_b: string | null;
  review_status: "pending" | "confirmed" | "rejected";
};

type ViewTab = "chat" | "cases" | "calendar" | "news" | "templates";

const TOOL_LABELS: Record<string, string> = {
  search_legislation: "Пошук норм у базі",
  traverse_relations: "Аналіз зв'язків норм",
  search_court_practice: "Пошук судової практики",
  search_case_files: "Читання файлів справи",
  update_case_memory: "Оновлення пам'яті справи",
  fetch_external_official_source: "Перевірка офіційного джерела",
};

const CATEGORY_LABELS: Record<string, string> = {
  criminal: "Кримінальне",
  civil: "Цивільне",
  military: "Військове",
  general: "Загальне",
};

const STARTER_DOC_PROMPTS = [
  "Позовна заява про розірвання договору та стягнення заборгованості",
  "Адвокатський запит до ТЦК та СП щодо проходження служби",
  "Клопотання про долучення доказів та витребування документів",
  "Відзив на позовну заяву з запереченням щодо позовної давності",
];

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || "");
      const base64 = result.includes(",") ? result.split(",")[1] : result;
      resolve(base64);
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

function downloadDocxFromBase64(base64: string, fileName: string) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const blob = new Blob([bytes], {
    type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName.endsWith(".docx") ? fileName : `${fileName}.docx`;
  a.click();
  URL.revokeObjectURL(url);
}

function openPrintPdf(html: string) {
  const win = window.open("", "_blank");
  if (!win) {
    alert("Дозвольте спливаючі вікна у браузері для друку / збереження PDF.");
    return;
  }
  win.document.open();
  win.document.write(html);
  win.document.close();
  setTimeout(() => win.print(), 300);
}

export default function YourEyePage() {
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [activeTab, setActiveTab] = useState<ViewTab>("chat");

  // Чат
  const [chats, setChats] = useState<ChatSummary[]>([]);
  const [currentChatId, setCurrentChatId] = useState<string | null>(null);
  const [activeCaseId, setActiveCaseId] = useState<string | null>(null);
  const [activeCaseTitle, setActiveCaseTitle] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);

  // Режим створення документів та історія чернеток
  const [docMode, setDocMode] = useState(false);
  const [activeDraftId, setActiveDraftId] = useState<string | null>(null);
  const [docDrafts, setDocDrafts] = useState<DraftSummary[]>([]);

  // Аудіо-запис
  const [recording, setRecording] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);

  // Справи
  const [cases, setCases] = useState<CaseRow[]>([]);
  const [selectedCase, setSelectedCase] = useState<CaseRow | null>(null);
  const [caseFiles, setCaseFiles] = useState<CaseFileRow[]>([]);
  const [caseTimeline, setCaseTimeline] = useState<TimelineRow[]>([]);
  const [caseContradictions, setCaseContradictions] = useState<CaseContradictionItem[]>([]);
  const [newCaseTitle, setNewCaseTitle] = useState("");
  const [newCaseCategory, setNewCaseCategory] = useState("criminal");
  const [newCaseDate, setNewCaseDate] = useState("");
  const [uploadProgress, setUploadProgress] = useState<{
    done: number;
    total: number;
    current: string;
  } | null>(null);

  // Календар
  const [events, setEvents] = useState<CalendarEvent[]>([]);
  const [evTitle, setEvTitle] = useState("");
  const [evDate, setEvDate] = useState("");
  const [evNotes, setEvNotes] = useState("");

  // Новини
  const [news, setNews] = useState<NewsItem[]>([]);
  const [lastSyncRun, setLastSyncRun] = useState<SyncRunInfo | null>(null);

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const caseFilesInputRef = useRef<HTMLInputElement>(null);

  const loadChats = async () => {
    try {
      const res = await fetch("/api/chats");
      const data = await res.json();
      if (res.ok && Array.isArray(data.chats)) setChats(data.chats);
    } catch {
      // порожня таблиця
    }
  };

  const loadDocDrafts = async () => {
    try {
      const res = await fetch("/api/documents");
      const data = await res.json();
      if (res.ok && Array.isArray(data.drafts)) {
        setDocDrafts(data.drafts);
      }
    } catch {
      // порожня таблиця
    }
  };

  const openDocDraft = async (draftId: string) => {
    setActiveTab("chat");
    setLoading(true);
    try {
      const res = await fetch(`/api/documents?draftId=${draftId}`);
      const data = await res.json();
      if (!res.ok || !data.draft) return;

      const draft = data.draft;
      const profile = draft.runtime_profile ?? {};
      const openQs = Array.isArray(draft.open_questions)
        ? draft.open_questions
        : [];
      const isReady =
        draft.status === "ready" || draft.status === "needs_lawyer_input";

      setCurrentChatId(draft.chat_id ?? null);
      setActiveCaseId(draft.case_id ?? null);
      const linkedCase = cases.find((c) => c.id === draft.case_id);
      setActiveCaseTitle(linkedCase?.title ?? null);
      setDocMode(true);
      setActiveDraftId(isReady ? null : draft.id);

      const text = isReady
        ? `Відновлено документ: **${profile.title || "Юридичний документ"}**. Натисни кнопку нижче, щоб завантажити .docx.`
        : `Чернетка: **${profile.title || "Юридичний документ"}**.\n\nЗалишилось уточнити:\n${openQs
          .map(
            (q: { question?: string; reason?: string }, i: number) =>
              `${i + 1}. **${q.question ?? "Поле"}**${q.reason ? ` — ${q.reason}` : ""}`
          )
          .join("\n")}`;

      setMessages([
        {
          id: draft.id,
          role: "assistant",
          content: text,
          docResult: {
            draftId: draft.id,
            status: draft.status,
            fromCache: true,
            profileTitle: profile.title || "Документ",
            profileSlug: profile.slug || "document",
            attachmentPlan: draft.attachments_plan ?? undefined,
            contradictions: draft.contradictions ?? [],
          },
        },
      ]);
    } finally {
      setLoading(false);
    }
  };

  const loadCases = async () => {
    try {
      const res = await fetch("/api/cases");
      const data = await res.json();
      if (res.ok && Array.isArray(data.cases)) setCases(data.cases);
    } catch {
      // порожня таблиця
    }
  };

  const loadCaseDetails = async (caseId: string) => {
    const res = await fetch(`/api/cases?caseId=${caseId}`);
    const data = await res.json();
    if (res.ok) {
      setSelectedCase(data.case);
      setCaseFiles(data.files ?? []);
      setCaseTimeline(data.timeline ?? []);
      setCaseContradictions(data.contradictions ?? []);
    }
  };

  const updateContradictionStatus = async (
    contradictionId: string,
    reviewStatus: "confirmed" | "rejected"
  ) => {
    if (!selectedCase) return;
    const res = await fetch("/api/cases", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        caseId: selectedCase.id,
        contradictionId,
        reviewStatus,
      }),
    });
    if (res.ok) {
      setCaseContradictions((prev) =>
        prev.map((item) =>
          item.id === contradictionId ? { ...item, review_status: reviewStatus } : item
        )
      );
    }
  };

  const loadCalendar = async () => {
    try {
      const res = await fetch("/api/calendar");
      const data = await res.json();
      if (res.ok && Array.isArray(data.events)) setEvents(data.events);
    } catch {
      // порожня таблиця
    }
  };

  const loadNews = async () => {
    try {
      const res = await fetch("/api/news");
      const data = await res.json();
      if (res.ok) {
        if (Array.isArray(data.news)) setNews(data.news);
        setLastSyncRun(data.lastSyncRun ?? null);
      }
    } catch {
      // порожня таблиця
    }
  };

  useEffect(() => {
    loadChats();
    loadDocDrafts();
    loadCases();
    loadCalendar();
    loadNews();
  }, []);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, loading]);

  const openChat = async (chat: ChatSummary) => {
    setActiveTab("chat");
    setCurrentChatId(chat.id);
    setActiveCaseId(chat.case_id);
    setActiveDraftId(null);
    const linkedCase = cases.find((c) => c.id === chat.case_id);
    setActiveCaseTitle(linkedCase?.title ?? null);
    setLoading(true);
    try {
      const res = await fetch(`/api/chats?chatId=${chat.id}`);
      const data = await res.json();
      if (res.ok && Array.isArray(data.messages)) {
        setMessages(
          data.messages.map((m: Message) => ({
            id: m.id,
            role: m.role === "assistant" ? "assistant" : "user",
            content: m.content,
            attachments: m.attachments ?? [],
            citations: m.citations ?? [],
            courtCitations: m.courtCitations ?? [],
            externalSources: m.externalSources ?? [],
            criticalReview: m.criticalReview ?? null,
            contradictionReport: m.contradictionReport ?? null,
            toolTrace: m.toolTrace ?? [],
            usedFallback: Boolean(m.usedFallback),
          }))
        );
      }
    } finally {
      setLoading(false);
    }
  };

  const deleteChat = async (e: React.MouseEvent, chatId: string) => {
    e.stopPropagation();
    await fetch(`/api/chats?chatId=${chatId}`, { method: "DELETE" });
    setChats((prev) => prev.filter((c) => c.id !== chatId));
    if (currentChatId === chatId) {
      setCurrentChatId(null);
      setActiveDraftId(null);
      setMessages([]);
    }
  };

  const startNewChat = (
    caseId: string | null = null,
    caseTitle: string | null = null
  ) => {
    setActiveTab("chat");
    setCurrentChatId(null);
    setActiveCaseId(caseId);
    setActiveCaseTitle(caseTitle);
    setActiveDraftId(null);
    setMessages([]);
    setAttachments([]);
  };

  const handleFilePick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    if (!files.length) return;
    const added: Attachment[] = [];
    for (const file of files) {
      if (file.size > 10 * 1024 * 1024) {
        alert(
          `Файл ${file.name} більший за 10 МБ. Додавайте великі документи через вкладку «Справи».`
        );
        continue;
      }
      const base64Data = await fileToBase64(file);
      added.push({
        mimeType: file.type || "application/octet-stream",
        base64Data,
        fileName: file.name,
      });
    }
    setAttachments((prev) => [...prev, ...added]);
    e.target.value = "";
  };

  const toggleRecording = async () => {
    if (recording) {
      mediaRecorderRef.current?.stop();
      setRecording(false);
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const recorder = new MediaRecorder(stream);
      audioChunksRef.current = [];

      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) audioChunksRef.current.push(ev.data);
      };

      recorder.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        const blob = new Blob(audioChunksRef.current, { type: "audio/webm" });
        const form = new FormData();
        form.append("file", blob, "voice.webm");
        setTranscribing(true);
        try {
          const res = await fetch("/api/transcribe", {
            method: "POST",
            body: form,
          });
          const data = await res.json();
          if (res.ok && data.text) {
            setInput((prev) => (prev ? `${prev} ${data.text}` : data.text));
          } else {
            alert(data.error || "Не вдалося розпізнати аудіо");
          }
        } finally {
          setTranscribing(false);
        }
      };

      mediaRecorderRef.current = recorder;
      recorder.start();
      setRecording(true);
    } catch {
      alert("Дозвольте доступ до мікрофона у браузері.");
    }
  };

  const sendMessage = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const text = input.trim();
    if ((!text && attachments.length === 0) || loading) return;

    const outgoingAttachments = [...attachments];
    const displayText =
      text ||
      `[Прикріплено: ${outgoingAttachments.map((a) => a.fileName).join(", ")}]`;

    setMessages((prev) => [
      ...prev,
      {
        id: Date.now().toString(),
        role: "user",
        content: displayText,
        attachments: outgoingAttachments.map((a) => ({
          fileName: a.fileName,
          mimeType: a.mimeType,
        })),
      },
    ]);
    setInput("");
    setAttachments([]);
    setLoading(true);

    try {
      if (docMode) {
        let ensuredChatId = currentChatId;
        if (!ensuredChatId) {
          const createRes = await fetch("/api/chats", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              title: text.slice(0, 60) || "Новий документ",
              case_id: activeCaseId,
            }),
          });
          const createData = await createRes.json();
          ensuredChatId = createData.chat?.id ?? createData.chatId ?? null;
          if (ensuredChatId) setCurrentChatId(ensuredChatId);
        }

        const allowPartial = /порожн|заповнити|проєкт|чернетк/i.test(text);

        const res = await fetch("/api/documents", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            chatId: ensuredChatId,
            caseId: activeCaseId,
            draftId: activeDraftId,
            message: text,
            allowPartialDraft: allowPartial,
          }),
        });

        const data = await res.json();
        if (!res.ok)
          throw new Error(data.error || "Помилка генерації документа");

        if (data.status === "gathering_info") {
          setActiveDraftId(data.draftId);
        } else {
          setActiveDraftId(null);
        }

        setMessages((prev) => [
          ...prev,
          {
            id: (Date.now() + 1).toString(),
            role: "assistant",
            content: data.message,
            docResult: {
              draftId: data.draftId,
              status: data.status,
              fromCache: Boolean(data.fromCache),
              profileTitle: data.profileTitle,
              profileSlug: data.profileSlug,
              docxBase64: data.docxBase64,
              printHtml: data.printHtml,
              attachmentPlan: data.attachmentPlan,
              contradictions: data.contradictions,
              needsLawyerAttention: data.needsLawyerAttention,
            },
          },
        ]);
        loadChats();
        loadDocDrafts();
        return;
      }

      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: text,
          chatId: currentChatId,
          caseId: activeCaseId,
          attachments: outgoingAttachments,
        }),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Помилка сервера");

      if (data.chatId && data.chatId !== currentChatId) {
        setCurrentChatId(data.chatId);
      }

      setMessages((prev) => [
        ...prev,
        {
          id: (Date.now() + 1).toString(),
          role: "assistant",
          content: data.answer,
          citations: data.citations ?? [],
          courtCitations: data.courtCitations ?? [],
          externalSources: data.externalSources ?? [],
          criticalReview: data.criticalReview ?? null,
          contradictionReport: data.contradictionReport ?? null,
          toolTrace: data.toolTrace ?? [],
          usedFallback: Boolean(data.usedFallback),
        },
      ]);
      loadChats();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Невідома помилка";
      setMessages((prev) => [
        ...prev,
        {
          id: (Date.now() + 1).toString(),
          role: "assistant",
          content: `Помилка: ${msg}`,
        },
      ]);
    } finally {
      setLoading(false);
    }
  };

  const createCase = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newCaseTitle.trim()) return;
    const res = await fetch("/api/cases", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: newCaseTitle.trim(),
        category: newCaseCategory,
        incident_date: newCaseDate || null,
      }),
    });
    const data = await res.json();
    if (res.ok && data.case) {
      setNewCaseTitle("");
      setNewCaseDate("");
      await loadCases();
      await loadCaseDetails(data.case.id);
    }
  };

  const uploadCaseFilesQueue = async (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    if (!selectedCase) return;
    const files = Array.from(e.target.files ?? []);
    if (!files.length) return;

    for (let i = 0; i < files.length; i++) {
      setUploadProgress({
        done: i,
        total: files.length,
        current: files[i].name,
      });
      const form = new FormData();
      form.append("caseId", selectedCase.id);
      form.append("file", files[i]);
      await fetch("/api/cases/upload", { method: "POST", body: form });
    }
    setUploadProgress(null);
    e.target.value = "";
    await loadCaseDetails(selectedCase.id);
  };

  const deleteCaseFile = async (fileId: string) => {
    if (!selectedCase) return;
    const ok = confirm(
      "Видалити цей документ зі справи? Його фрагменти та події хронології також будуть видалені."
    );
    if (!ok) return;

    const res = await fetch(
      `/api/cases/upload?fileId=${encodeURIComponent(fileId)}`,
      { method: "DELETE" }
    );
    if (res.ok) {
      await loadCaseDetails(selectedCase.id);
    } else {
      const data = await res.json().catch(() => ({}));
      alert(data.error || "Не вдалося видалити документ");
    }
  };

  const addCalendarEvent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!evTitle.trim() || !evDate) return;
    const res = await fetch("/api/calendar", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: evTitle.trim(),
        event_at: evDate,
        notes: evNotes.trim() || null,
      }),
    });
    if (res.ok) {
      setEvTitle("");
      setEvDate("");
      setEvNotes("");
      loadCalendar();
    }
  };

  const deleteCalendarEvent = async (id: string) => {
    await fetch(`/api/calendar?id=${id}`, { method: "DELETE" });
    setEvents((prev) => prev.filter((ev) => ev.id !== id));
  };

  const markNewsRead = async (id: string) => {
    await fetch("/api/news", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id }),
    });
    setNews((prev) =>
      prev.map((n) => (n.id === id ? { ...n, is_read: true } : n))
    );
  };

  const unreadNewsCount = news.filter((n) => !n.is_read).length;

  const navItems: Array<{
    id: ViewTab;
    label: string;
    icon: React.ReactNode;
    badge?: number;
  }> = [
      {
        id: "chat",
        label: "Чати",
        icon: <MessageSquare className="w-4 h-4" />,
      },
      {
        id: "cases",
        label: "Справи",
        icon: <FolderOpen className="w-4 h-4" />,
      },
      {
        id: "calendar",
        label: "Календар",
        icon: <Calendar className="w-4 h-4" />,
      },
      {
        id: "news",
        label: "Новини",
        icon: <Newspaper className="w-4 h-4" />,
        badge: unreadNewsCount > 0 ? unreadNewsCount : undefined,
      },
      {
        id: "templates",
        label: "Шаблони",
        icon: <BookTemplate className="w-4 h-4" />,
      },
    ];

  return (
    <div className="flex h-screen w-full bg-[#131314] text-[#e3e3e3] overflow-hidden font-sans">
      {/* Ліва панель */}
      {sidebarOpen && (
        <aside className="w-64 shrink-0 bg-[#1e1f20] flex flex-col border-r border-white/10 p-3">
          <div className="flex items-center justify-between px-2 py-2 mb-3">
            <div className="flex items-center gap-2 font-semibold text-base tracking-tight">
              <Scale className="w-5 h-5 text-blue-400" />
              <span>Your Eye</span>
            </div>
            <button
              onClick={() => setSidebarOpen(false)}
              className="p-1.5 rounded-lg hover:bg-white/10 text-gray-400 hover:text-white"
              title="Згорнути панель"
            >
              <PanelLeftClose className="w-4 h-4" />
            </button>
          </div>

          <div className="space-y-1.5 mb-3">
            <button
              onClick={() => {
                setActiveTab("cases");
                loadCases();
              }}
              className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl bg-blue-600/20 hover:bg-blue-600/30 text-blue-300 text-sm font-medium transition"
            >
              <FolderPlus className="w-4 h-4" />
              <span>+ Справа</span>
            </button>

            <button
              onClick={() => startNewChat(null, null)}
              className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl hover:bg-white/10 text-sm transition"
            >
              <Plus className="w-4 h-4 text-gray-300" />
              <span>Новий чат</span>
            </button>
          </div>

          <nav className="space-y-1 mb-4 pb-3 border-b border-white/10">
            {navItems.map((item) => (
              <button
                key={item.id}
                onClick={() => {
                  setActiveTab(item.id);
                  if (item.id === "cases") loadCases();
                  if (item.id === "calendar") loadCalendar();
                  if (item.id === "news") loadNews();
                  if (item.id === "templates") loadDocDrafts();
                }}
                className={`w-full flex items-center justify-between px-3 py-2 rounded-lg text-sm transition ${activeTab === item.id
                    ? "bg-white/10 text-white font-medium"
                    : "text-gray-300 hover:bg-white/5"
                  }`}
              >
                <span className="flex items-center gap-2.5">
                  {item.icon}
                  <span>{item.label}</span>
                </span>
                {item.badge !== undefined && (
                  <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-blue-500 text-white">
                    {item.badge}
                  </span>
                )}
              </button>
            ))}
          </nav>

          <div className="flex-1 overflow-y-auto space-y-1">
            <p className="px-3 mb-2 text-xs font-medium text-gray-500 uppercase tracking-wider">
              Історія чатів
            </p>
            {chats.length === 0 ? (
              <p className="px-3 text-xs text-gray-500">
                Поки немає збережених чатів
              </p>
            ) : (
              chats.map((c) => (
                <div
                  key={c.id}
                  onClick={() => openChat(c)}
                  className={`group flex items-center justify-between gap-2 px-3 py-2 rounded-lg text-sm cursor-pointer transition ${currentChatId === c.id && activeTab === "chat"
                      ? "bg-white/10 text-white"
                      : "text-gray-300 hover:bg-white/5"
                    }`}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <MessageSquare className="w-3.5 h-3.5 shrink-0 text-gray-400" />
                    <span className="truncate">{c.title}</span>
                  </div>
                  <button
                    onClick={(e) => deleteChat(e, c.id)}
                    className="opacity-0 group-hover:opacity-100 p-1 rounded hover:bg-white/10 text-gray-400 hover:text-red-400 transition"
                    title="Видалити чат"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))
            )}

            <p className="px-3 mt-5 mb-2 text-xs font-medium text-gray-500 uppercase tracking-wider">
              Документи
            </p>
            {docDrafts.length === 0 ? (
              <p className="px-3 text-xs text-gray-500">
                Поки немає створених документів
              </p>
            ) : (
              docDrafts.map((d) => (
                <div
                  key={d.id}
                  onClick={() => openDocDraft(d.id)}
                  className={`flex items-center justify-between gap-2 px-3 py-2 rounded-lg text-sm cursor-pointer transition ${activeDraftId === d.id
                      ? "bg-blue-600/20 text-blue-200"
                      : "text-gray-300 hover:bg-white/5"
                    }`}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <FileText className="w-3.5 h-3.5 shrink-0 text-blue-400" />
                    <span className="truncate">
                      {d.runtime_profile?.title || "Чернетка документа"}
                    </span>
                  </div>
                </div>
              ))
            )}
          </div>

          <div className="pt-3 mt-2 border-t border-white/10 px-2 text-xs text-gray-500">
            Your Eye • Supabase + Gemini/Groq
          </div>
        </aside>
      )}

      {/* Основна зона */}
      <main className="flex-1 flex flex-col min-w-0 relative">
        <header className="h-14 shrink-0 flex items-center justify-between px-4 border-b border-white/5">
          <div className="flex items-center gap-3 min-w-0">
            {!sidebarOpen && (
              <button
                onClick={() => setSidebarOpen(true)}
                className="p-2 rounded-lg hover:bg-white/10 text-gray-400 hover:text-white"
                title="Відкрити панель"
              >
                <PanelLeftOpen className="w-4 h-4" />
              </button>
            )}
            <span className="text-sm font-medium text-gray-300 truncate">
              {activeTab === "chat" &&
                (activeCaseTitle
                  ? `Справа: ${activeCaseTitle}`
                  : docMode
                    ? "Універсальне створення документів"
                    : "Юридичний агент")}
              {activeTab === "cases" && "Справи (50+ файлів)"}
              {activeTab === "calendar" && "Календар засідань і строків"}
              {activeTab === "news" && "Новини законодавства"}
              {activeTab === "templates" && "Шаблони та чернетки документів"}
            </span>
          </div>
          <span className="text-xs px-2.5 py-1 rounded-full bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 shrink-0">
            {docMode ? "Document Intelligence" : "Agent Loop + Verifier"}
          </span>
        </header>

        {/* ВКЛАДКА: ЧАТ */}
        {activeTab === "chat" && (
          <>
            <div className="flex-1 overflow-y-auto px-4 py-6">
              <div className="max-w-3xl mx-auto space-y-6">
                {messages.length === 0 && (
                  <div className="py-20 text-center space-y-4">
                    <div className="inline-flex p-3 rounded-2xl bg-blue-500/10 text-blue-400">
                      <Scale className="w-8 h-8" />
                    </div>
                    <h1 className="text-2xl font-semibold text-white">
                      {activeCaseTitle
                        ? `Чат у справі «${activeCaseTitle}»`
                        : "Чим допомогти по праву України?"}
                    </h1>
                    <p className="text-sm text-gray-400 max-w-md mx-auto">
                      Агент сам визначає галузі права, шукає норми й судову
                      практику, перевіряє дію закону в часі та звіряє кожну
                      цитату кодом.
                    </p>
                  </div>
                )}

                {messages.map((m) => (
                  <div
                    key={m.id}
                    className={`rounded-2xl px-4 py-3 text-sm leading-relaxed ${m.role === "user"
                        ? "bg-[#2a2b2e] text-white max-w-[85%] ml-auto"
                        : "bg-transparent text-[#e3e3e3] w-full max-w-full px-0"
                      }`}
                  >
                    {m.toolTrace && m.toolTrace.length > 0 && (
                      <div className="mb-3 flex flex-wrap gap-1.5">
                        {m.toolTrace.map((t, idx) => (
                          <span
                            key={idx}
                            className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full bg-white/5 border border-white/10 text-gray-400"
                          >
                            <Wrench className="w-3 h-3 text-blue-400" />
                            {TOOL_LABELS[t.name] ?? t.name}
                          </span>
                        ))}
                        {m.usedFallback && (
                          <span className="text-[11px] px-2 py-0.5 rounded-full bg-amber-500/10 border border-amber-500/30 text-amber-300">
                            Groq fallback
                          </span>
                        )}
                      </div>
                    )}

                    {m.role === "user" ? (
                      <div className="space-y-2">
                        <div className="whitespace-pre-wrap">{m.content}</div>
                        {m.attachments && m.attachments.length > 0 && (
                          <div className="flex flex-wrap gap-1.5 pt-1">
                            {m.attachments.map((att, idx) => (
                              <span
                                key={idx}
                                className="text-[11px] px-2 py-0.5 rounded bg-white/10 text-gray-200"
                              >
                                {att.fileName || "вкладення"}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    ) : (
                      <div className="space-y-3 text-[15px] leading-7 text-[#e3e3e3]">
                        <ReactMarkdown
                          remarkPlugins={[remarkGfm]}
                          components={{
                            h1: ({ ...props }) => (
                              <h1
                                className="text-xl font-semibold text-white mt-5 mb-2"
                                {...props}
                              />
                            ),
                            h2: ({ ...props }) => (
                              <h2
                                className="text-lg font-semibold text-white mt-5 mb-2"
                                {...props}
                              />
                            ),
                            h3: ({ ...props }) => (
                              <h3
                                className="text-base font-semibold text-blue-200 mt-4 mb-1.5"
                                {...props}
                              />
                            ),
                            p: ({ ...props }) => (
                              <p
                                className="mb-3 last:mb-0 text-[#e3e3e3]"
                                {...props}
                              />
                            ),
                            strong: ({ ...props }) => (
                              <strong
                                className="font-semibold text-white"
                                {...props}
                              />
                            ),
                            em: ({ ...props }) => (
                              <em className="italic text-gray-200" {...props} />
                            ),
                            ul: ({ ...props }) => (
                              <ul
                                className="list-disc pl-6 space-y-1.5 my-2 marker:text-blue-400"
                                {...props}
                              />
                            ),
                            ol: ({ ...props }) => (
                              <ol
                                className="list-decimal pl-6 space-y-1.5 my-2 marker:text-blue-400 marker:font-medium"
                                {...props}
                              />
                            ),
                            li: ({ ...props }) => (
                              <li className="pl-1 leading-7" {...props} />
                            ),
                            hr: () => <hr className="my-5 border-white/10" />,
                            blockquote: ({ ...props }) => (
                              <blockquote
                                className="border-l-2 border-blue-400/60 pl-4 py-1 my-3 text-gray-300 bg-white/5 rounded-r-lg"
                                {...props}
                              />
                            ),
                            table: ({ ...props }) => (
                              <div className="overflow-x-auto my-3">
                                <table
                                  className="w-full text-sm border-collapse border border-white/10"
                                  {...props}
                                />
                              </div>
                            ),
                            th: ({ ...props }) => (
                              <th
                                className="border border-white/10 bg-white/5 px-3 py-2 text-left font-semibold text-white"
                                {...props}
                              />
                            ),
                            td: ({ ...props }) => (
                              <td
                                className="border border-white/10 px-3 py-2 text-gray-200"
                                {...props}
                              />
                            ),
                            a: ({ ...props }) => (
                              <a
                                className="text-blue-400 hover:text-blue-300 underline underline-offset-2"
                                target="_blank"
                                rel="noreferrer"
                                {...props}
                              />
                            ),
                          }}
                        >
                          {m.content}
                        </ReactMarkdown>
                      </div>
                    )}

                    {m.citations && m.citations.length > 0 && (
                      <div className="mt-4 pt-3 border-t border-white/10">
                        <p className="text-xs font-medium text-gray-400 mb-2">
                          Використані норми з бази:
                        </p>
                        <div className="flex flex-wrap gap-2">
                          {m.citations.map((c, idx) => (
                            <a
                              key={idx}
                              href={c.source_url ?? "#"}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1.5 text-xs px-2.5 py-1 rounded-lg bg-[#1e1f20] hover:bg-white/10 border border-white/10 text-blue-300 transition"
                            >
                              <span>
                                {c.title}, ст. {c.article} (ред. {c.valid_from})
                              </span>
                              <ExternalLink className="w-3 h-3" />
                            </a>
                          ))}
                        </div>
                      </div>
                    )}

                    {m.courtCitations && m.courtCitations.length > 0 && (
                      <div className="mt-3">
                        <p className="text-xs font-medium text-gray-400 mb-2">
                          Судова практика:
                        </p>
                        <div className="flex flex-wrap gap-2">
                          {m.courtCitations.map((c, idx) => (
                            <a
                              key={idx}
                              href={c.source_url ?? "#"}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1.5 text-xs px-2.5 py-1 rounded-lg bg-[#1e1f20] hover:bg-white/10 border border-amber-500/20 text-amber-300 transition"
                            >
                              <Gavel className="w-3 h-3" />
                              <span>
                                {c.court} № {c.case_number}
                              </span>
                            </a>
                          ))}
                        </div>
                      </div>
                    )}

                    {m.externalSources && m.externalSources.length > 0 && (
                      <div className="mt-3">
                        <p className="text-xs font-medium text-gray-400 mb-2">
                          Офіційні джерела (перевірено):
                        </p>
                        <div className="flex flex-wrap gap-2">
                          {m.externalSources.map((s, idx) => (
                            <a
                              key={idx}
                              href={s.url}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1.5 text-xs px-2.5 py-1 rounded-lg bg-[#1e1f20] hover:bg-white/10 border border-emerald-500/20 text-emerald-300 transition"
                            >
                              <Globe className="w-3 h-3" />
                              <span className="truncate max-w-[260px]">
                                {s.title}
                              </span>
                              <ExternalLink className="w-3 h-3" />
                            </a>
                          ))}
                        </div>
                      </div>
                    )}

                    {m.role === "assistant" &&
                      ((m.criticalReview?.uncertaintyNotes?.length ?? 0) > 0 ||
                        (m.contradictionReport?.contradictions?.length ?? 0) >
                        0) && (
                        <div className="mt-3 rounded-xl bg-amber-500/10 border border-amber-500/30 p-3 text-xs text-amber-200 space-y-1">
                          <div className="flex items-center gap-1.5 font-semibold">
                            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                            <span>Аудит і зауваження до відповіді</span>
                          </div>
                          {m.criticalReview?.uncertaintyNotes?.map((note, idx) => (
                            <div key={`cr-${idx}`}>{note}</div>
                          ))}
                          {m.contradictionReport?.contradictions?.map(
                            (item, idx) => (
                              <div key={`ctr-${idx}`}>{item.summary}</div>
                            )
                          )}
                        </div>
                      )}

                    {m.docResult && (
                      <div className="mt-3 space-y-2.5">
                        {(m.docResult.contradictions?.length ||
                          m.docResult.needsLawyerAttention?.length) && (
                            <div className="rounded-xl bg-amber-500/10 border border-amber-500/30 p-3 text-xs text-amber-200 space-y-1">
                              <div className="flex items-center gap-1.5 font-semibold">
                                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                                <span>Потребує уваги адвоката</span>
                              </div>
                              {m.docResult.contradictions?.map((c, idx) => (
                                <div key={`c-${idx}`}>
                                  Суперечність ({c.topic}): {c.source_a} «{c.value_a}»
                                  vs {c.source_b} «{c.value_b}».
                                </div>
                              ))}
                              {m.docResult.needsLawyerAttention?.map((n, idx) => (
                                <div key={`n-${idx}`}>{n.reason}</div>
                              ))}
                            </div>
                          )}

                        {(m.docResult.docxBase64 ||
                          m.docResult.printHtml ||
                          m.docResult.status === "ready" ||
                          m.docResult.status === "needs_lawyer_input") && (
                            <div className="flex flex-wrap gap-2">
                              {m.docResult.docxBase64 ? (
                                <button
                                  type="button"
                                  onClick={() =>
                                    downloadDocxFromBase64(
                                      m.docResult!.docxBase64!,
                                      `${m.docResult!.profileSlug || "document"}.docx`
                                    )
                                  }
                                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-xs font-medium text-white transition"
                                >
                                  <Download className="w-3.5 h-3.5" />
                                  <span>Завантажити .docx</span>
                                </button>
                              ) : (
                                (m.docResult.status === "ready" ||
                                  m.docResult.status ===
                                  "needs_lawyer_input") && (
                                  <a
                                    href={`/api/documents?draftId=${m.docResult.draftId}&format=docx`}
                                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-xs font-medium text-white transition"
                                  >
                                    <Download className="w-3.5 h-3.5" />
                                    <span>Завантажити .docx</span>
                                  </a>
                                )
                              )}
                              {m.docResult.printHtml && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    openPrintPdf(m.docResult!.printHtml!)
                                  }
                                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/15 text-xs font-medium text-white transition"
                                >
                                  <Printer className="w-3.5 h-3.5" />
                                  <span>PDF / Друк</span>
                                </button>
                              )}
                            </div>
                          )}
                      </div>
                    )}
                  </div>
                ))}

                {loading && (
                  <div className="flex items-center gap-2 text-sm text-gray-400">
                    <Loader2 className="w-4 h-4 animate-spin text-blue-400" />
                    <span>
                      {docMode
                        ? "Досліджую вимоги, готую документ та проводжу 5-рівневу перевірку..."
                        : "Агент аналізує запит, викликає інструменти й перевіряє цитати..."}
                    </span>
                  </div>
                )}

                <div ref={messagesEndRef} />
              </div>
            </div>

            <div className="shrink-0 p-4 pt-2">
              <form
                onSubmit={sendMessage}
                className="max-w-3xl mx-auto bg-[#1e1f20] border border-white/10 rounded-3xl p-2 px-3 flex flex-col gap-2"
              >
                {attachments.length > 0 && (
                  <div className="flex flex-wrap gap-2 px-2 pt-1">
                    {attachments.map((att, idx) => (
                      <span
                        key={idx}
                        className="inline-flex items-center gap-1.5 text-xs px-2.5 py-1 rounded-lg bg-white/10 text-gray-200"
                      >
                        <span className="truncate max-w-[180px]">
                          {att.fileName}
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            setAttachments((prev) =>
                              prev.filter((_, i) => i !== idx)
                            )
                          }
                          className="text-gray-400 hover:text-white"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </span>
                    ))}
                  </div>
                )}

                <textarea
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      sendMessage();
                    }
                  }}
                  placeholder={
                    recording
                      ? "Йде запис голосу... натисни квадратик, щоб зупинити"
                      : transcribing
                        ? "Розпізнаю українську мову через Groq Whisper..."
                        : docMode
                          ? activeDraftId
                            ? "Введіть відповідь на уточнювальні питання..."
                            : "Опишіть, який юридичний документ потрібно скласти..."
                          : "Опиши ситуацію, закинь договір чи продиктуй голосом..."
                  }
                  rows={1}
                  className="w-full bg-transparent outline-none resize-none text-sm px-2 py-1.5 text-white placeholder:text-gray-500 max-h-40"
                />

                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  accept=".pdf,.doc,.docx,.txt,.xlsx,.csv"
                  className="hidden"
                  onChange={handleFilePick}
                />
                <input
                  ref={imageInputRef}
                  type="file"
                  multiple
                  accept="image/*"
                  className="hidden"
                  onChange={handleFilePick}
                />

                <div className="flex items-center justify-between px-1">
                  <div className="flex items-center gap-1 text-gray-400">
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      title="Додати файл"
                      className="p-2 rounded-full hover:bg-white/10 hover:text-white transition"
                    >
                      <Paperclip className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => imageInputRef.current?.click()}
                      title="Додати фото / скан"
                      className="p-2 rounded-full hover:bg-white/10 hover:text-white transition"
                    >
                      <ImageIcon className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={toggleRecording}
                      disabled={transcribing}
                      title={
                        recording
                          ? "Зупинити запис"
                          : "Записати голос (Groq Whisper)"
                      }
                      className={`p-2 rounded-full transition ${recording
                          ? "bg-red-500/20 text-red-400 animate-pulse"
                          : "hover:bg-white/10 hover:text-white"
                        }`}
                    >
                      {transcribing ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : recording ? (
                        <Square className="w-4 h-4" />
                      ) : (
                        <Mic className="w-4 h-4" />
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setDocMode((prev) => !prev);
                        if (docMode) setActiveDraftId(null);
                      }}
                      title="Увімкнути універсальний режим створення юридичного документа"
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-full text-xs font-medium transition ${docMode
                          ? "bg-blue-600 text-white"
                          : "hover:bg-white/10 text-gray-300"
                        }`}
                    >
                      <FileText className="w-3.5 h-3.5" />
                      <span>
                        {activeDraftId ? "Уточнення док." : "Документ"}
                      </span>
                    </button>
                  </div>

                  <button
                    type="submit"
                    disabled={
                      loading || (!input.trim() && attachments.length === 0)
                    }
                    className="p-2 rounded-full bg-blue-600 hover:bg-blue-500 disabled:opacity-40 text-white transition"
                  >
                    <Send className="w-4 h-4" />
                  </button>
                </div>
              </form>
            </div>
          </>
        )}

        {/* ВКЛАДКА: СПРАВИ */}
        {activeTab === "cases" && (
          <div className="flex-1 overflow-y-auto p-6">
            <div className="max-w-5xl mx-auto grid grid-cols-1 md:grid-cols-3 gap-6">
              <div className="space-y-4">
                <form
                  onSubmit={createCase}
                  className="bg-[#1e1f20] border border-white/10 rounded-2xl p-4 space-y-3"
                >
                  <h2 className="text-sm font-semibold text-white">
                    Нова справа
                  </h2>
                  <input
                    value={newCaseTitle}
                    onChange={(e) => setNewCaseTitle(e.target.value)}
                    placeholder="Назва справи (напр. ТОВ Агромаш)"
                    className="w-full bg-[#131314] border border-white/10 rounded-lg px-3 py-2 text-sm text-white outline-none"
                  />
                  <select
                    value={newCaseCategory}
                    onChange={(e) => setNewCaseCategory(e.target.value)}
                    className="w-full bg-[#131314] border border-white/10 rounded-lg px-3 py-2 text-sm text-white outline-none"
                  >
                    <option value="criminal">Кримінальне право</option>
                    <option value="civil">Цивільне право</option>
                    <option value="military">Військове право</option>
                    <option value="general">Інше / змішане</option>
                  </select>
                  <input
                    type="date"
                    value={newCaseDate}
                    onChange={(e) => setNewCaseDate(e.target.value)}
                    className="w-full bg-[#131314] border border-white/10 rounded-lg px-3 py-2 text-sm text-white outline-none"
                  />
                  <button
                    type="submit"
                    className="w-full bg-blue-600 hover:bg-blue-500 text-white text-sm font-medium py-2 rounded-lg transition"
                  >
                    Створити справу
                  </button>
                </form>

                <div className="space-y-2">
                  {cases.map((c) => (
                    <div
                      key={c.id}
                      onClick={() => loadCaseDetails(c.id)}
                      className={`p-3 rounded-xl border cursor-pointer transition ${selectedCase?.id === c.id
                          ? "bg-blue-600/15 border-blue-500/40"
                          : "bg-[#1e1f20] border-white/10 hover:bg-white/5"
                        }`}
                    >
                      <div className="flex items-center gap-2 text-sm font-medium text-white">
                        <FolderOpen className="w-4 h-4 text-blue-400 shrink-0" />
                        <span className="truncate">{c.title}</span>
                      </div>
                      <p className="text-xs text-gray-400 mt-1">
                        {CATEGORY_LABELS[c.category ?? "general"] ?? c.category}
                        {c.incident_date ? ` • подія ${c.incident_date}` : ""}
                      </p>
                    </div>
                  ))}
                </div>
              </div>

              <div className="md:col-span-2 bg-[#1e1f20] border border-white/10 rounded-2xl p-5 space-y-5">
                {!selectedCase ? (
                  <div className="py-16 text-center text-sm text-gray-400">
                    Оберіть або створіть справу зліва, щоб завантажити файли
                    (підтримується пакетне завантаження чергою 50+ файлів).
                  </div>
                ) : (
                  <>
                    <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-white/10">
                      <div>
                        <h2 className="text-lg font-semibold text-white">
                          {selectedCase.title}
                        </h2>
                        <p className="text-xs text-gray-400">
                          Файлів: {caseFiles.length} • Подій у хронології:{" "}
                          {caseTimeline.length}
                        </p>
                      </div>
                      <div className="flex gap-2">
                        <input
                          ref={caseFilesInputRef}
                          type="file"
                          multiple
                          accept=".pdf,.doc,.docx,.txt,.xlsx,.xls,.csv,.md,image/*"
                          className="hidden"
                          onChange={uploadCaseFilesQueue}
                        />
                        <button
                          onClick={() => caseFilesInputRef.current?.click()}
                          disabled={Boolean(uploadProgress)}
                          className="inline-flex items-center gap-2 px-3 py-2 rounded-lg bg-white/10 hover:bg-white/15 text-sm text-white transition"
                        >
                          <Upload className="w-4 h-4" />
                          <span>Додати файли</span>
                        </button>
                        <button
                          onClick={() =>
                            startNewChat(selectedCase.id, selectedCase.title)
                          }
                          className="inline-flex items-center gap-2 px-3 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-sm text-white transition"
                        >
                          <MessageSquare className="w-4 h-4" />
                          <span>Чат по справі</span>
                        </button>
                      </div>
                    </div>

                    {uploadProgress && (
                      <div className="p-3 rounded-xl bg-blue-500/10 border border-blue-500/30 text-sm text-blue-200 flex items-center gap-3">
                        <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                        <span>
                          Оброблено {uploadProgress.done}/{uploadProgress.total}
                          : {uploadProgress.current}
                        </span>
                      </div>
                    )}

                    <div className="space-y-2">
                      <h3 className="text-xs font-semibold uppercase tracking-wider text-gray-400">
                        Завантажені документи
                      </h3>
                      {caseFiles.length === 0 ? (
                        <p className="text-sm text-gray-500">
                          Документів ще немає.
                        </p>
                      ) : (
                        <div className="space-y-2 max-h-64 overflow-y-auto pr-1">
                          {caseFiles.map((f) => (
                            <div
                              key={f.id}
                              className="p-3 rounded-xl bg-[#131314] border border-white/5"
                            >
                              <div className="flex items-center justify-between gap-2">
                                <div className="flex items-center gap-2 text-sm font-medium text-white min-w-0">
                                  <FileText className="w-4 h-4 text-blue-400 shrink-0" />
                                  <span className="truncate">{f.file_name}</span>
                                  {f.doc_type && (
                                    <span className="text-[11px] px-2 py-0.5 rounded bg-white/5 text-gray-300 shrink-0">
                                      {f.doc_type}
                                    </span>
                                  )}
                                </div>
                                <button
                                  type="button"
                                  onClick={() => deleteCaseFile(f.id)}
                                  title="Видалити документ"
                                  className="p-1.5 rounded-lg hover:bg-red-500/15 text-gray-400 hover:text-red-400 transition shrink-0"
                                >
                                  <Trash2 className="w-4 h-4" />
                                </button>
                              </div>
                              {f.summary && (
                                <p className="text-xs text-gray-400 mt-1.5 leading-relaxed">
                                  {f.summary}
                                </p>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    {caseTimeline.length > 0 && (
                      <div className="space-y-2 pt-3 border-t border-white/10">
                        <h3 className="text-xs font-semibold uppercase tracking-wider text-gray-400">
                          Автоматична хронологія справи
                        </h3>
                        <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
                          {caseTimeline.map((ev) => (
                            <div
                              key={ev.id}
                              className="flex gap-3 text-xs bg-[#131314] p-2.5 rounded-lg"
                            >
                              <span className="text-blue-300 font-mono shrink-0 flex items-center gap-1">
                                <Clock className="w-3 h-3" />
                                {ev.event_date ?? ev.event_date_raw ?? "—"}
                              </span>
                              <div>
                                <div className="font-medium text-white">
                                  {ev.title}
                                </div>
                                {ev.details && (
                                  <div className="text-gray-400 mt-0.5">
                                    {ev.details}
                                  </div>
                                )}
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    <div className="space-y-2 pt-3 border-t border-white/10">
                      <h3 className="text-xs font-semibold uppercase tracking-wider text-gray-400">
                        Суперечності у справі ({caseContradictions.length})
                      </h3>
                      {caseContradictions.length === 0 ? (
                        <p className="text-xs text-gray-500">
                          Суперечностей не виявлено.
                        </p>
                      ) : (
                        <div className="space-y-2 max-h-60 overflow-y-auto pr-1">
                          {caseContradictions.map((item) => (
                            <div
                              key={item.id}
                              className="p-3 rounded-xl bg-[#131314] border border-amber-500/20 space-y-2 text-xs"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <span className="font-semibold text-amber-200">
                                  {item.topic} • {item.severity}
                                </span>
                                <span className="text-[11px] px-2 py-0.5 rounded bg-white/5 text-gray-300">
                                  {item.review_status === "confirmed"
                                    ? "Підтверджено"
                                    : item.review_status === "rejected"
                                      ? "Відхилено"
                                      : "Очікує перевірки"}
                                </span>
                              </div>
                              <p className="text-gray-300">{item.summary}</p>
                              {(item.source_a || item.source_b) && (
                                <div className="text-[11px] text-gray-400">
                                  {item.source_a}: «{item.value_a}» vs {item.source_b}: «{item.value_b}»
                                </div>
                              )}
                              <div className="flex gap-2">
                                <button
                                  type="button"
                                  onClick={() =>
                                    updateContradictionStatus(item.id, "confirmed")
                                  }
                                  className="px-2.5 py-1 rounded-lg bg-emerald-600/25 hover:bg-emerald-600/40 text-emerald-200 font-medium transition"
                                >
                                  Підтвердити
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    updateContradictionStatus(item.id, "rejected")
                                  }
                                  className="px-2.5 py-1 rounded-lg bg-red-600/20 hover:bg-red-600/35 text-red-200 font-medium transition"
                                >
                                  Відхилити
                                </button>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </>
                )}
              </div>
            </div>
          </div>
        )}

        {/* ВКЛАДКА: КАЛЕНДАР */}
        {activeTab === "calendar" && (
          <div className="flex-1 overflow-y-auto p-6">
            <div className="max-w-3xl mx-auto space-y-6">
              <form
                onSubmit={addCalendarEvent}
                className="bg-[#1e1f20] border border-white/10 rounded-2xl p-4 grid grid-cols-1 md:grid-cols-3 gap-3"
              >
                <input
                  value={evTitle}
                  onChange={(e) => setEvTitle(e.target.value)}
                  placeholder="Назва (напр. Засідання у справі...)"
                  className="bg-[#131314] border border-white/10 rounded-lg px-3 py-2 text-sm text-white outline-none"
                />
                <input
                  type="datetime-local"
                  value={evDate}
                  onChange={(e) => setEvDate(e.target.value)}
                  className="bg-[#131314] border border-white/10 rounded-lg px-3 py-2 text-sm text-white outline-none"
                />
                <button
                  type="submit"
                  className="bg-blue-600 hover:bg-blue-500 text-white text-sm font-medium rounded-lg py-2 transition"
                >
                  Додати подію
                </button>
                <input
                  value={evNotes}
                  onChange={(e) => setEvNotes(e.target.value)}
                  placeholder="Нотатки / адреса суду / зал (необов'язково)"
                  className="md:col-span-3 bg-[#131314] border border-white/10 rounded-lg px-3 py-2 text-sm text-white outline-none"
                />
              </form>

              <div className="space-y-2">
                {events.length === 0 ? (
                  <p className="text-center text-sm text-gray-500 py-8">
                    Запланованих засідань або строків поки немає.
                  </p>
                ) : (
                  events.map((ev) => (
                    <div
                      key={ev.id}
                      className="flex items-start justify-between gap-4 p-4 rounded-xl bg-[#1e1f20] border border-white/10"
                    >
                      <div>
                        <div className="font-medium text-white text-sm">
                          {ev.title}
                        </div>
                        <div className="text-xs text-blue-300 mt-1">
                          {new Date(ev.event_at).toLocaleString("uk-UA")}
                        </div>
                        {ev.notes && (
                          <div className="text-xs text-gray-400 mt-1">
                            {ev.notes}
                          </div>
                        )}
                      </div>
                      <button
                        onClick={() => deleteCalendarEvent(ev.id)}
                        className="p-1.5 rounded hover:bg-white/10 text-gray-400 hover:text-red-400"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        )}

        {/* ВКЛАДКА: НОВИНИ */}
        {activeTab === "news" && (
          <div className="flex-1 overflow-y-auto p-6">
            <div className="max-w-3xl mx-auto space-y-3">
              <div className="p-3 rounded-xl bg-[#1e1f20] border border-white/10 text-xs flex flex-wrap items-center justify-between gap-2">
                <span className="text-gray-300">
                  Остання синхронізація (`sync_runs`):{" "}
                  <strong className="text-white">
                    {lastSyncRun?.status ?? "немає даних"}
                  </strong>
                  {lastSyncRun?.summary ? ` — ${lastSyncRun.summary}` : ""}
                </span>
                <span className="text-gray-500">
                  {lastSyncRun?.started_at
                    ? new Date(lastSyncRun.started_at).toLocaleString("uk-UA")
                    : "—"}
                </span>
              </div>

              {news.length === 0 ? (
                <div className="text-center py-16 space-y-2">
                  <p className="text-sm text-gray-400">
                    Новин законодавства поки немає. Наступним кроком підключимо
                    щоденний GitHub Actions моніторинг ВРУ.
                  </p>
                </div>
              ) : (
                news.map((n) => (
                  <div
                    key={n.id}
                    className={`p-4 rounded-xl border transition ${n.is_read
                        ? "bg-[#1e1f20]/60 border-white/5"
                        : "bg-[#1e1f20] border-blue-500/30"
                      }`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <h3 className="text-sm font-semibold text-white">
                        {n.title}
                      </h3>
                      {!n.is_read && (
                        <button
                          onClick={() => markNewsRead(n.id)}
                          className="shrink-0 inline-flex items-center gap-1 text-xs text-emerald-400 hover:text-emerald-300"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          <span>Прочитано</span>
                        </button>
                      )}
                    </div>
                    <p className="text-xs text-gray-300 mt-1.5 leading-relaxed">
                      {n.summary}
                    </p>
                    <div className="flex items-center justify-between mt-3 text-[11px] text-gray-500">
                      <span>
                        {new Date(n.published_at).toLocaleDateString("uk-UA")}
                      </span>
                      {n.source_url && (
                        <a
                          href={n.source_url}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-blue-400 hover:underline"
                        >
                          <span>Джерело</span>
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {/* ВКЛАДКА: ШАБЛОНИ ТА ЧЕРНЕТКИ */}
        {activeTab === "templates" && (
          <div className="flex-1 overflow-y-auto p-6">
            <div className="max-w-4xl mx-auto space-y-6">
              <div className="bg-[#1e1f20] border border-white/10 rounded-2xl p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="text-base font-semibold text-white">
                      Швидкий старт юридичного документа
                    </h2>
                    <p className="text-xs text-gray-400 mt-0.5">
                      Система сама визначить вимоги та підтягне норми — каталогом
                      шаблонів не обмежена.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setDocMode(true);
                      setActiveDraftId(null);
                      setActiveTab("chat");
                    }}
                    className="px-3.5 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-xs font-medium text-white transition"
                  >
                    Відкрити режим «Документ»
                  </button>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                  {STARTER_DOC_PROMPTS.map((prompt) => (
                    <button
                      key={prompt}
                      type="button"
                      onClick={() => {
                        setDocMode(true);
                        setActiveDraftId(null);
                        setInput(prompt);
                        setActiveTab("chat");
                      }}
                      className="text-left p-3 rounded-xl bg-[#131314] hover:bg-white/5 border border-white/10 text-xs text-gray-200 transition"
                    >
                      {prompt}
                    </button>
                  ))}
                </div>
              </div>

              <div className="bg-[#1e1f20] border border-white/10 rounded-2xl p-5 space-y-3">
                <h3 className="text-sm font-semibold text-white">
                  Збережені чернетки та готові документи ({docDrafts.length})
                </h3>
                {docDrafts.length === 0 ? (
                  <p className="text-xs text-gray-500">
                    Чернеток ще немає. Запусти створення документа в чаті.
                  </p>
                ) : (
                  <div className="space-y-2">
                    {docDrafts.map((d) => (
                      <div
                        key={d.id}
                        onClick={() => openDocDraft(d.id)}
                        className="flex items-center justify-between gap-3 p-3 rounded-xl bg-[#131314] hover:bg-white/5 border border-white/5 cursor-pointer transition"
                      >
                        <div className="min-w-0">
                          <div className="text-sm font-medium text-white truncate">
                            {d.runtime_profile?.title || "Чернетка документа"}
                          </div>
                          <div className="text-[11px] text-gray-400">
                            Статус: {d.status} •{" "}
                            {new Date(d.updated_at).toLocaleString("uk-UA")}
                          </div>
                        </div>
                        <span className="text-xs text-blue-400 shrink-0">
                          Відкрити
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}