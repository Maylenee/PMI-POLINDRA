"""Turso (libSQL) client over the HTTP pipeline API (Hrana v2). No extra dependency: httpx ships with openai.

Env:
  TURSO_DATABASE_URL   libsql://<db>-<org>.turso.io   (https:// also accepted)
  TURSO_AUTH_TOKEN     database token

Schema (created on first use):
  pmi_records(kind, id, data, updated_at)   industri / mahasiswa / pembimbing / kelompok, one JSON per row
  rag_docs(doc_id, doc_name, pages, chunks, dim, embedder, bytes, source, updated_at)
  rag_chunks(id, doc_id, page, text, embedding)
  meta(key, value)
"""

import os
from typing import Any, Optional

import httpx

SCHEMA = [
    "CREATE TABLE IF NOT EXISTS pmi_records (kind TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, "
    "updated_at TEXT NOT NULL, PRIMARY KEY (kind, id))",
    "CREATE TABLE IF NOT EXISTS rag_docs (doc_id TEXT PRIMARY KEY, doc_name TEXT NOT NULL, pages INTEGER NOT NULL DEFAULT 0, "
    "chunks INTEGER NOT NULL DEFAULT 0, dim INTEGER NOT NULL DEFAULT 0, embedder TEXT NOT NULL DEFAULT 'local', "
    "bytes INTEGER NOT NULL DEFAULT 0, source TEXT NOT NULL DEFAULT 'upload', updated_at TEXT NOT NULL)",
    "CREATE TABLE IF NOT EXISTS rag_chunks (id TEXT PRIMARY KEY, doc_id TEXT NOT NULL, page INTEGER NOT NULL, "
    "text TEXT NOT NULL, embedding TEXT NOT NULL)",
    "CREATE INDEX IF NOT EXISTS idx_rag_chunks_doc ON rag_chunks (doc_id)",
    "CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT)",
]

_ready = False


class DbError(RuntimeError):
    pass


def enabled() -> bool:
    return bool(os.getenv("TURSO_DATABASE_URL") and os.getenv("TURSO_AUTH_TOKEN"))


def _endpoint() -> str:
    url = (os.getenv("TURSO_DATABASE_URL") or "").strip().rstrip("/")
    for prefix in ("libsql://", "wss://", "ws://"):
        if url.startswith(prefix):
            url = "https://" + url[len(prefix):]
    if not url.startswith("http"):
        url = "https://" + url
    return url + "/v2/pipeline"


def _arg(v: Any) -> dict:
    if v is None:
        return {"type": "null"}
    if isinstance(v, bool):
        return {"type": "integer", "value": str(int(v))}
    if isinstance(v, int):
        return {"type": "integer", "value": str(v)}
    if isinstance(v, float):
        return {"type": "float", "value": v}
    return {"type": "text", "value": str(v)}


def _cell(c: dict) -> Any:
    t, v = c.get("type"), c.get("value")
    if t == "null":
        return None
    if t == "integer":
        return int(v)
    if t == "float":
        return float(v)
    return v


def _stmt(sql: str, args: Optional[list] = None) -> dict:
    return {"sql": sql, "args": [_arg(a) for a in (args or [])], "want_rows": True}


def _rows(result: Optional[dict]) -> list[list]:
    return [[_cell(c) for c in row] for row in (result or {}).get("rows", [])]


async def _pipeline(requests: list[dict]) -> list[dict]:
    if not enabled():
        raise DbError("Database belum dikonfigurasi: isi TURSO_DATABASE_URL dan TURSO_AUTH_TOKEN.")
    headers = {"Authorization": f"Bearer {os.environ['TURSO_AUTH_TOKEN'].strip()}", "Content-Type": "application/json"}
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(connect=15, read=60, write=60, pool=15)) as c:
            r = await c.post(_endpoint(), headers=headers, json={"requests": requests + [{"type": "close"}]})
    except httpx.HTTPError as e:
        raise DbError(f"Turso tidak terjangkau: {e}") from e
    if r.status_code in (401, 403):
        raise DbError("Turso menolak token (TURSO_AUTH_TOKEN salah atau kedaluwarsa).")
    if r.status_code >= 400:
        raise DbError(f"Turso HTTP {r.status_code}: {r.text[:300]}")
    results = r.json().get("results", [])
    for res in results:
        if res.get("type") == "error":
            raise DbError(res.get("error", {}).get("message", "Turso error"))
    return results


async def ensure_schema() -> None:
    global _ready
    if _ready:
        return
    await _pipeline([{"type": "execute", "stmt": _stmt(s)} for s in SCHEMA])
    _ready = True


async def query(sql: str, args: Optional[list] = None) -> list[list]:
    """Run one statement, return rows as lists."""
    await ensure_schema()
    res = await _pipeline([{"type": "execute", "stmt": _stmt(sql, args)}])
    return _rows(res[0]["response"]["result"])


async def transaction(statements: list[tuple[str, list]]) -> None:
    """Run statements atomically (BEGIN ... COMMIT, ROLLBACK on any failure)."""
    if not statements:
        return
    await ensure_schema()
    steps: list[dict] = [{"stmt": _stmt("BEGIN")}]
    for i, (sql, args) in enumerate(statements):
        steps.append({"stmt": _stmt(sql, args), "condition": {"type": "ok", "step": i}})
    last = len(statements)
    steps.append({"stmt": _stmt("COMMIT"), "condition": {"type": "ok", "step": last}})
    steps.append({"stmt": _stmt("ROLLBACK"), "condition": {"type": "not", "cond": {"type": "ok", "step": last + 1}}})

    res = await _pipeline([{"type": "batch", "batch": {"steps": steps}}])
    out = res[0]["response"]["result"]
    errors = [e for e in out.get("step_errors", []) if e]
    if errors:
        raise DbError(errors[0].get("message", "Transaksi gagal"))
    if out["step_results"][last + 1] is None:
        raise DbError("Transaksi gagal (COMMIT tidak dijalankan)")


async def meta_get(key: str) -> Optional[str]:
    rows = await query("SELECT value FROM meta WHERE key = ?", [key])
    return rows[0][0] if rows else None


def meta_set_stmt(key: str, value: str) -> tuple[str, list]:
    return ("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", [key, value])
