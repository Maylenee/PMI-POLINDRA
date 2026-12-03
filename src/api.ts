/**
 * Backend routes (EdgeOne Makers):
 *   agents/chat       POST /chat       streaming RAG chat (SSE)
 *   agents/stop       POST /stop       abort a running chat
 *   agents/rag-stats  POST /rag-stats  knowledge-base documents + stats (public)
 *   agents/pmi-data   POST /pmi-data   PMI data in Turso (get = public, writes = admin)
 *   agents/rag-admin  POST /rag-admin  trigger/manage the RAG index (admin)
 *   agents/admin-login POST /admin-login  server-side login, returns a token
 *   cloud-functions/history  POST /history  restore a conversation
 */

import type { PmiData } from "./data";

const JSON_HEADERS = { "Content-Type": "application/json" };

export interface HistoryMessage {
  id: string;
  role: string;
  content: string;
  timestamp: number;
}

export interface RagDoc {
  docId: string;
  name: string;
  pages: number;
  chunks: number;
  bytes: number;
  embedder: string;
  source?: "build" | "upload" | "sync";
  updatedAt?: string | null;
}

export interface RagStats {
  status: string;
  error?: string;
  generatedAt?: string | null;
  sourceDir?: string;
  storage?: "turso" | "disk";
  totalChunks: number;
  totalPages: number;
  documents: RagDoc[];
}

export interface RagMatch {
  docId: string;
  docName: string;
  page: number;
  score: number;
  text: string;
}

export interface StreamCallbacks {
  onTextDelta?: (delta: string) => void;
  onToolInput?: (toolCallId: string, toolName: string, input: unknown) => void;
  onToolOutput?: (toolCallId: string, output: unknown) => void;
  onFinish?: (stopped?: boolean) => void;
  onError?: (err: Error) => void;
}

interface SSEEvent {
  type: string;
  delta?: string;
  toolCallId?: string;
  toolName?: string;
  input?: unknown;
  output?: unknown;
  stopped?: boolean;
  errorText?: string;
}

/** Knowledge-base stats. The agents runtime wants POST + JSON body + a conversation id header. */
export async function fetchRagStats(conversationId: string): Promise<RagStats> {
  const res = await fetch("/rag-stats", {
    method: "POST",
    headers: { ...JSON_HEADERS, "makers-conversation-id": conversationId },
    body: "{}",
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data: RagStats = await res.json();
  if (data.status === "error") throw new Error(data.error || "rag-stats error");
  return data;
}

/** Restore chat after a refresh (history reads conversation_id from the body). */
export async function fetchConversationHistory(conversationId: string): Promise<HistoryMessage[]> {
  if (!conversationId) return [];
  try {
    const res = await fetch("/history", {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify({ conversation_id: conversationId }),
    });
    if (!res.ok) return [];
    const data = await res.json().catch(() => null);
    return Array.isArray(data?.messages) ? data.messages : [];
  } catch {
    return [];
  }
}

/**
 * Send a message and stream the reply (SSE: text-delta, tool-input-available,
 * tool-output-available, finish, error). Returns an AbortController.
 */
export function sendMessageStream(
  message: string,
  cb: StreamCallbacks,
  conversationId: string,
): AbortController {
  const ctrl = new AbortController();

  (async () => {
    try {
      const res = await fetch("/chat", {
        method: "POST",
        headers: { ...JSON_HEADERS, "makers-conversation-id": conversationId },
        body: JSON.stringify({ message }),
        signal: ctrl.signal,
      });
      if (!res.ok) {
        cb.onError?.(new Error(`HTTP ${res.status}: ${await res.text().catch(() => "")}`));
        return;
      }
      const reader = res.body?.getReader();
      if (!reader) {
        cb.onError?.(new Error("Streaming tidak didukung browser ini"));
        return;
      }

      const decoder = new TextDecoder();
      let buffer = "";
      let finished = false;

      const dispatch = (e: SSEEvent) => {
        switch (e.type) {
          case "text-delta":
            cb.onTextDelta?.(e.delta ?? "");
            break;
          case "tool-input-available":
            cb.onToolInput?.(e.toolCallId ?? "", e.toolName ?? "", e.input);
            break;
          case "tool-output-available":
            cb.onToolOutput?.(e.toolCallId ?? "", e.output);
            break;
          case "finish":
            finished = true;
            cb.onFinish?.(e.stopped);
            break;
          case "error":
            cb.onError?.(new Error(e.errorText || "stream error"));
            break;
        }
      };

      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const parts = buffer.split("\n\n");
        buffer = parts.pop() || "";
        for (const part of parts) {
          const line = part.split("\n").find((l) => l.startsWith("data: "));
          if (!line) continue;
          try {
            dispatch(JSON.parse(line.slice(6)));
          } catch {
            /* ignore malformed event */
          }
        }
      }
      if (!finished) cb.onFinish?.();
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
      cb.onError?.(err instanceof Error ? err : new Error(String(err)));
    }
  })();

  return ctrl;
}

/**
 * Abort the running agent. Must NOT send the makers-conversation-id header:
 * the runtime would replace chat's signal with this request's. The target id
 * travels in the body only.
 */
export async function stopAgent(conversationId: string): Promise<boolean> {
  try {
    const res = await fetch("/stop", {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify({ conversation_id: conversationId }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

// ── Admin: login, PMI data, RAG trigger ──────────────────────────────────────

export class AuthError extends Error {}

const TOKEN_KEY = "pmi_token";
export const getToken = (): string => { try { return localStorage.getItem(TOKEN_KEY) ?? ""; } catch { return ""; } };
const setToken = (t: string) => { try { localStorage.setItem(TOKEN_KEY, t); } catch { /* blocked */ } };
export const clearToken = () => { try { localStorage.removeItem(TOKEN_KEY); } catch { /* blocked */ } };

/** POST JSON to an agents route (they need a conversation-id header). Throws on `status: "error"`. */
async function post<T>(path: string, body: Record<string, unknown>): Promise<T> {
  const res = await fetch(path, {
    method: "POST",
    headers: { ...JSON_HEADERS, "makers-conversation-id": crypto.randomUUID() },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  if (data?.status === "error") {
    if (data.code === "auth") { clearToken(); throw new AuthError(data.error); }
    throw new Error(data.error || "Terjadi kesalahan");
  }
  return data as T;
}

export async function adminLogin(username: string, password: string): Promise<void> {
  const r = await post<{ token: string }>("/admin-login", { username, password });
  setToken(r.token);
}

export type PmiKind = keyof PmiData;

export interface RemotePmiData {
  data: PmiData | null; // null = database not configured
  storage: "turso" | "none";
  version: string;
}

export const fetchRemotePmiData = () => post<RemotePmiData>("/pmi-data", { action: "get" });

const authed = <T,>(path: string, body: Record<string, unknown>) => post<T>(path, { ...body, token: getToken() });

export const savePmiRow = (kind: PmiKind, row: unknown) => authed("/pmi-data", { action: "upsert", kind, row });
export const deletePmiRow = (kind: PmiKind, id: string) => authed("/pmi-data", { action: "delete", kind, id });
export const replacePmiData = (data: PmiData) => authed("/pmi-data", { action: "replace", data });

export interface RagAdminResult extends RagStats {
  dbConfigured: boolean;
  gatewayConfigured: boolean;
  dataStale?: boolean;
  document?: { docId: string; name: string; chunks: number; embedder: string };
  deleted?: boolean;
  imported?: string[];
  documents: RagDoc[];
}

export type RagAction = "status" | "sync_data" | "reindex" | "import_build" | "delete" | "upload";

export const ragAdmin = (action: RagAction, extra: Record<string, unknown> = {}) =>
  authed<RagAdminResult>("/rag-admin", { action, ...extra });

export async function uploadRagFile(file: File): Promise<RagAdminResult> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return ragAdmin("upload", { filename: file.name, content_base64: btoa(bin) });
}
