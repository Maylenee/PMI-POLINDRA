import { useEffect, useMemo, useRef, useState } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { RotateCcw, SendHorizontal, Square } from "lucide-react";
import {
  fetchConversationHistory,
  fetchRagStats,
  sendMessageStream,
  stopAgent,
  type RagMatch,
  type RagStats,
} from "../api";

type Part =
  | { type: "text"; text: string }
  | { type: "tool"; toolCallId: string; toolName: string; output?: unknown };

type Message = { id: string; role: "user" | "assistant"; parts: Part[]; timestamp: number };

const ID_KEY = "pmi_chat_id";
const MSGS_KEY = (id: string) => `pmi_chat_msgs_${id}`;

const STARTERS = [
  "Apa saja persyaratan untuk mengikuti PMI?",
  "Bagaimana prosedur PMI sebelum, saat, dan setelah pelaksanaan?",
  "Bagaimana penilaian seminar dan laporan PMI?",
  "Berapa lama durasi pelaksanaan PMI?",
];

// ── storage helpers ──────────────────────────────────────────────────────────
function lsGet(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}
function lsSet(key: string, value: string) {
  try { localStorage.setItem(key, value); } catch { /* blocked */ }
}
function lsDel(key: string) {
  try { localStorage.removeItem(key); } catch { /* blocked */ }
}
function currentConversationId(): string {
  let id = lsGet(ID_KEY);
  if (!id) {
    id = crypto.randomUUID();
    lsSet(ID_KEY, id);
  }
  return id;
}

// ── message helpers ──────────────────────────────────────────────────────────
const textOf = (m: Message) => m.parts.map((p) => (p.type === "text" ? p.text : "")).join("");

/** Chunks the model retrieved for this answer, one per (doc, page), best first. */
function sourcesOf(m: Message): RagMatch[] {
  const seen = new Map<string, RagMatch>();
  for (const p of m.parts) {
    if (p.type !== "tool" || p.toolName !== "retrieve") continue;
    const matches = (p.output as { matches?: RagMatch[] } | undefined)?.matches ?? [];
    for (const x of matches) {
      const key = `${x.docId}#${x.page}`;
      if (x.score > 0 && !seen.has(key)) seen.set(key, x);
    }
  }
  return [...seen.values()].sort((a, b) => b.score - a.score).slice(0, 3);
}

/** Some models squash a GFM table onto one line; put each row back on its own line. */
function fixTables(md: string): string {
  let fenced = false;
  return md
    .split("\n")
    .map((line) => {
      if (/^\s*(```|~~~)/.test(line)) { fenced = !fenced; return line; }
      if (fenced || !line.includes("| |")) return line;
      const start = line.indexOf("|");
      const rows = line.slice(start).replace(/\|\s+\|/g, "|\n|").split("\n");
      return /^\|\s*:?-{3,}/.test(rows[1]?.trim() ?? "") ? line.slice(0, start) + "\n" + rows.join("\n") : line;
    })
    .join("\n");
}

const fmtSize = (b: number) => (b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);

// ── component ────────────────────────────────────────────────────────────────
export default function Chat() {
  const convId = useRef(currentConversationId());
  const abortRef = useRef<AbortController | null>(null);
  const botIdRef = useRef("");
  const scrollRef = useRef<HTMLDivElement>(null);

  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);

  // Restore: local copy first, backend history as fallback.
  useEffect(() => {
    let alive = true;
    const stored = lsGet(MSGS_KEY(convId.current));
    if (stored) {
      try {
        const parsed = JSON.parse(stored) as Message[];
        if (parsed.length) { setMessages(parsed); setReady(true); return; }
      } catch { /* fall through */ }
    }
    fetchConversationHistory(convId.current).then((h) => {
      if (!alive) return;
      setMessages(h.map((x) => ({
        id: x.id,
        role: x.role === "user" ? "user" : "assistant",
        parts: [{ type: "text", text: x.content }],
        timestamp: x.timestamp,
      })));
      setReady(true);
    });
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    if (ready && !busy && messages.length) lsSet(MSGS_KEY(convId.current), JSON.stringify(messages));
  }, [messages, busy, ready]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
  }, [messages, busy]);

  const patchBot = (fn: (parts: Part[]) => Part[]) =>
    setMessages((prev) => prev.map((m) => (m.id === botIdRef.current ? { ...m, parts: fn(m.parts) } : m)));

  const appendText = (text: string) =>
    patchBot((parts) => {
      const last = parts[parts.length - 1];
      return last?.type === "text"
        ? [...parts.slice(0, -1), { type: "text", text: last.text + text }]
        : [...parts, { type: "text", text }];
    });

  function send(raw: string) {
    const text = raw.trim();
    if (!text || busy) return;
    setInput("");
    setError(null);
    setBusy(true);

    const botId = crypto.randomUUID();
    botIdRef.current = botId;
    setMessages((prev) => [
      ...prev,
      { id: crypto.randomUUID(), role: "user", parts: [{ type: "text", text }], timestamp: Date.now() },
      { id: botId, role: "assistant", parts: [], timestamp: Date.now() },
    ]);

    abortRef.current = sendMessageStream(
      text,
      {
        onTextDelta: appendText,
        onToolInput: (toolCallId, toolName) => patchBot((p) => [...p, { type: "tool", toolCallId, toolName }]),
        onToolOutput: (id, output) =>
          patchBot((p) => p.map((x) => (x.type === "tool" && x.toolCallId === id ? { ...x, output } : x))),
        onFinish: (stopped) => {
          setBusy(false);
          abortRef.current = null;
          if (stopped) appendText("\n\n*Dihentikan.*");
        },
        onError: (err) => {
          setBusy(false);
          abortRef.current = null;
          setError(err.message);
          patchBot((p) => (p.some((x) => x.type === "text" && x.text) ? p : [{ type: "text", text: "Gagal mendapat jawaban. Pastikan layanan backend berjalan." }]));
        },
      },
      convId.current,
    );
  }

  function stop() {
    abortRef.current?.abort();
    abortRef.current = null;
    setBusy(false);
    appendText("\n\n*Dihentikan.*");
    void stopAgent(convId.current);
  }

  function reset() {
    lsDel(MSGS_KEY(convId.current));
    const id = crypto.randomUUID();
    lsSet(ID_KEY, id);
    convId.current = id;
    setMessages([]);
    setError(null);
  }

  return (
    <div className="chat-layout">
      <section className="card card--hard chat" aria-label="Percakapan">
        <div className="chat-bar">
          <div className="chat-bar-title">
            <span className={`dot ${busy ? "dot--busy" : ""}`} />
            Asisten PMI
          </div>
          <button className="btn btn--sm" onClick={reset} disabled={busy || !messages.length}>
            <RotateCcw size={14} /> Percakapan baru
          </button>
        </div>

        <div className="chat-scroll" ref={scrollRef} aria-live="polite">
          {ready && messages.length === 0 && (
            <div className="start">
              <h2>Tanya apa soal PMI?</h2>
              <p className="muted">Jawaban diambil dari panduan PMI dan data magang terkini. Mulai dari salah satu ini:</p>
              <ol className="steps">
                {STARTERS.map((q, i) => (
                  <li key={q}>
                    <button className="step" onClick={() => send(q)}>
                      <span className="step-n">{i + 1}</span>
                      {q}
                    </button>
                  </li>
                ))}
              </ol>
            </div>
          )}

          {messages.map((m) => {
            const body = textOf(m);
            const sources = m.role === "assistant" ? sourcesOf(m) : [];
            if (m.role === "assistant" && !body && !sources.length) return null;
            return (
              <article key={m.id} className={`msg msg--${m.role === "user" ? "user" : "bot"}`}>
                <span className="msg-who">{m.role === "user" ? "Anda" : "Asisten"}</span>
                <div className="msg-body">
                  {m.role === "user" ? body : <div className="md"><Markdown remarkPlugins={[remarkGfm]}>{fixTables(body)}</Markdown></div>}
                </div>
                {sources.length > 0 && (
                  <div className="sources">
                    {sources.map((s) => (
                      <details className="source" key={`${s.docId}#${s.page}`}>
                        <summary>
                          <span className="source-name">{s.docName}</span>
                          <span className="source-page">hlm. {s.page}</span>
                        </summary>
                        <p>{s.text.length > 700 ? s.text.slice(0, 700) + "…" : s.text}</p>
                      </details>
                    ))}
                  </div>
                )}
              </article>
            );
          })}

          {busy && (
            <div className="busy">
              <span className="busy-dots"><i /><i /><i /></span>
              Mencari di dokumen…
            </div>
          )}
          {error && <div className="chat-error" role="alert">{error}</div>}
        </div>

        <form className="chat-input" onSubmit={(e) => { e.preventDefault(); send(input); }}>
          <input
            className="input"
            placeholder="Tulis pertanyaan tentang PMI…"
            aria-label="Pertanyaan"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            disabled={busy}
          />
          {busy ? (
            <button type="button" className="btn btn--danger" onClick={stop}><Square size={14} /> Berhenti</button>
          ) : (
            <button type="submit" className="btn btn--primary" disabled={!input.trim()}>
              <SendHorizontal size={16} /> Kirim
            </button>
          )}
        </form>
      </section>

      <KnowledgeBase conversationId={convId.current} />
    </div>
  );
}

function KnowledgeBase({ conversationId }: { conversationId: string }) {
  const [stats, setStats] = useState<RagStats | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    fetchRagStats(conversationId).then(setStats).catch(() => setFailed(true));
  }, [conversationId]);

  const updated = useMemo(
    () => (stats?.generatedAt ? new Date(stats.generatedAt).toLocaleDateString("id-ID", { day: "numeric", month: "short", year: "numeric" }) : ""),
    [stats],
  );

  return (
    <aside className="card kb" aria-label="Sumber pengetahuan">
      <div className="card-head"><h3>Sumber jawaban</h3></div>
      {failed && <p className="empty">Daftar dokumen belum tersedia.</p>}
      {!stats && !failed && <p className="empty">Memuat…</p>}
      {stats && (
        <>
          <ul>
            {stats.documents.map((d) => (
              <li key={d.docId}>
                <div className="kb-name">{d.name}</div>
                <div className="kb-meta">{d.pages} hlm · {d.chunks} potongan · {fmtSize(d.bytes)}</div>
              </li>
            ))}
          </ul>
          <div className="kb-foot">{stats.totalChunks} potongan teks terindeks{updated && ` · diperbarui ${updated}`}</div>
        </>
      )}
    </aside>
  );
}
