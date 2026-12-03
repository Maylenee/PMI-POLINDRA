"""RAG core: embeddings, chunking, storage, retrieval, stats, ingest.

Deliberately free of the OpenAI Agents SDK so `public/prepare-rag/prepare_rag_data.py`
can load this file directly by path (the pip package `agents` has the same
name as this folder).

Storage
  Turso configured (TURSO_DATABASE_URL + TURSO_AUTH_TOKEN): tables rag_docs / rag_chunks are the
  source of truth. On first use the documents bundled in agents/_data/ are imported once.
  Admin can then upload, delete, re-embed and sync PMI data from the panel.
  Turso not configured (or unreachable): read-only fallback to agents/_data/ on disk.

Disk layout (build output of prepare_rag_data.py, also the fallback):
  rag_index.json        -> {generated_at, documents: [{docId, doc_name, pages, chunks, dim, embedder, bytes}]}
  rag_doc_<docId>.json  -> {docId, doc_name, dim, embedder, chunks: [{id, page, text, embedding}]}
"""

import asyncio
import hashlib
import json
import math
import os
import re
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Optional

DATA_DIR = Path(__file__).parent / "_data"
INDEX_KEY = "rag:index"
DOC_KEY = "rag:doc:"

CHUNK_WORDS = 400
CHUNK_OVERLAP = 80
TOP_K = 5
LOCAL_DIM = 256


def log(tag: str, *args, err: bool = False) -> None:
    ts = datetime.now(timezone.utc).isoformat(timespec="milliseconds")
    print(f"[{tag}][{ts}]", *args, file=sys.stderr if err else sys.stdout, flush=True)


# ── Embeddings ──────────────────────────────────────────────────────────────
# "api"   : OpenAI-compatible gateway (AI_GATEWAY_BASE_URL / AI_GATEWAY_API_KEY)
# "local" : deterministic hashing embedder, works offline.
# Each document remembers which embedder built it, and queries are embedded with
# the same one, so vectors always live in the same space.

_client = None


def _api_client():
    global _client
    if _client is None:
        key, url = os.getenv("AI_GATEWAY_API_KEY"), os.getenv("AI_GATEWAY_BASE_URL")
        if not key or not url:
            _client = False
        else:
            try:
                from openai import AsyncOpenAI
            except ImportError:
                log("embed", "openai SDK not installed; using local embedder", err=True)
                _client = False
            else:
                _client = AsyncOpenAI(api_key=key, base_url=url)
    return _client


def local_embed(text: str) -> list[float]:
    vec = [0.0] * LOCAL_DIM
    for raw in text.lower().split():
        tok = "".join(c for c in raw if c.isalnum())
        if not tok:
            continue
        h = int(hashlib.md5(tok.encode()).hexdigest(), 16)
        vec[h % LOCAL_DIM] += 1.0 if (h >> 8) & 1 else -1.0
    norm = math.sqrt(sum(v * v for v in vec))
    return [round(v / norm, 4) for v in vec] if norm else vec


EMBED_BATCH = 64


async def embed_texts(texts: list[str], embedder: str = "api") -> tuple[list[list[float]], str]:
    """Embed texts. Returns (vectors, embedder_actually_used). All vectors come from one embedder."""
    client = _api_client() if embedder == "api" else False
    if client and texts:
        try:
            model = os.getenv("AI_GATEWAY_EMBED_MODEL", "text-embedding-3-small")
            out: list[list[float]] = []
            for i in range(0, len(texts), EMBED_BATCH):
                resp = await client.embeddings.create(model=model, input=texts[i:i + EMBED_BATCH])
                out += [[round(x, 5) for x in d.embedding] for d in resp.data]
            return out, "api"
        except Exception as e:
            log("embed", f"gateway failed ({e}); using local embedder", err=True)
    return [local_embed(t) for t in texts], "local"


def chunk_text(text: str, page: int) -> list[dict]:
    words = (text or "").split()
    step = CHUNK_WORDS - CHUNK_OVERLAP
    return [
        {"page": page, "text": " ".join(words[i:i + CHUNK_WORDS])}
        for i in range(0, len(words), step)
    ]


# ── Helpers shared with the build script ─────────────────────────────────────

def doc_id_for(name: str) -> str:
    s = re.sub(r"[\s.]+", "_", name.strip())
    return re.sub(r"[^\w\-]", "", s).strip("_") or "doc"


def read_pdf_bytes(data: bytes) -> dict[int, str]:
    """Extract text per page from PDF bytes."""
    import io

    from pypdf import PdfReader

    pages: dict[int, str] = {}
    for i, page in enumerate(PdfReader(io.BytesIO(data)).pages, start=1):
        try:
            pages[i] = (page.extract_text() or "").strip()
        except Exception as e:  # keep going on a bad page
            log("pdf", f"page {i}: {e}", err=True)
            pages[i] = ""
    return pages


def now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds")


# ── Disk storage (build output, read-only fallback) ──────────────────────────

_disk_cache: dict[str, dict] = {}


def _disk_path(key: str) -> Path:
    return DATA_DIR / f"{key.replace(':', '_')}.json"


def read_blob(key: str) -> Optional[dict]:
    if key not in _disk_cache:
        try:
            _disk_cache[key] = json.loads(_disk_path(key).read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return None
    return _disk_cache[key]


def write_blob(key: str, payload: dict) -> None:
    """Disk write, used by the prepare script."""
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    _disk_path(key).write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")


def _disk_docs() -> list[dict]:
    return [{**d, "source": "build", "updated_at": ""} for d in (read_blob(INDEX_KEY) or {}).get("documents", [])]


# ── Turso storage ────────────────────────────────────────────────────────────

def _database():
    from . import _db  # lazy: prepare_rag_data.py loads this file by path, without a package

    return _db


def use_db() -> bool:
    return _database().enabled()


_bootstrapped = False
_chunk_cache: dict[str, tuple[str, list[dict]]] = {}


async def save_document(doc_id: str, name: str, pages: int, chunks: list[dict], embedder: str,
                        nbytes: int, source: str) -> dict:
    """Replace one document (row + chunks) atomically. chunks: [{page, text, embedding}]."""
    db = _database()
    ts = now()
    dim = len(chunks[0]["embedding"]) if chunks else 0
    stmts: list[tuple[str, list]] = [
        ("DELETE FROM rag_chunks WHERE doc_id = ?", [doc_id]),
        ("INSERT INTO rag_docs (doc_id, doc_name, pages, chunks, dim, embedder, bytes, source, updated_at) "
         "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(doc_id) DO UPDATE SET doc_name = excluded.doc_name, "
         "pages = excluded.pages, chunks = excluded.chunks, dim = excluded.dim, embedder = excluded.embedder, "
         "bytes = excluded.bytes, source = excluded.source, updated_at = excluded.updated_at",
         [doc_id, name, pages, len(chunks), dim, embedder, nbytes, source, ts]),
    ]
    for i, c in enumerate(chunks):
        stmts.append(("INSERT INTO rag_chunks (id, doc_id, page, text, embedding) VALUES (?, ?, ?, ?, ?)",
                      [f"{doc_id}-{i}", doc_id, int(c["page"]), c["text"], json.dumps(c["embedding"])]))
    await db.transaction(stmts)
    _chunk_cache.pop(doc_id, None)
    return {"docId": doc_id, "name": name, "pages": pages, "chunks": len(chunks), "embedder": embedder}


async def delete_document(doc_id: str) -> bool:
    db = _database()
    exists = await db.query("SELECT 1 FROM rag_docs WHERE doc_id = ?", [doc_id])
    await db.transaction([
        ("DELETE FROM rag_chunks WHERE doc_id = ?", [doc_id]),
        ("DELETE FROM rag_docs WHERE doc_id = ?", [doc_id]),
    ])
    _chunk_cache.pop(doc_id, None)
    return bool(exists)


async def ingest(doc_id: str, name: str, pages: int, chunks: list[dict], nbytes: int, source: str) -> dict:
    """Embed chunks ([{page, text}]) and store them as one document."""
    if not chunks:
        raise ValueError("Tidak ada teks yang bisa diindeks.")
    vectors, embedder = await embed_texts([c["text"] for c in chunks])
    return await save_document(
        doc_id, name, pages,
        [{"page": c["page"], "text": c["text"], "embedding": vectors[i]} for i, c in enumerate(chunks)],
        embedder, nbytes, source,
    )


async def ingest_pdf(filename: str, data: bytes) -> dict:
    stem = re.sub(r"\.pdf$", "", filename.strip(), flags=re.I)
    pages = await asyncio.to_thread(read_pdf_bytes, data)
    chunks = [c for n, t in pages.items() for c in chunk_text(t, n)]
    if not chunks:
        raise ValueError("PDF tidak berisi teks yang bisa dibaca (mungkin hasil pindai/gambar).")
    return await ingest(doc_id_for(stem), stem, len(pages), chunks, len(data), "upload")


async def ingest_text(filename: str, data: bytes) -> dict:
    stem = re.sub(r"\.(txt|md)$", "", filename.strip(), flags=re.I)
    text = data.decode("utf-8", errors="replace")
    chunks = chunk_text(text, 1)
    return await ingest(doc_id_for(stem), stem, 1, chunks, len(data), "upload")


async def import_build(overwrite: bool = True) -> list[str]:
    """Copy the documents bundled in agents/_data/ into Turso. Returns the imported docIds."""
    db = _database()
    have = {r[0] for r in await db.query("SELECT doc_id FROM rag_docs")}
    done = []
    for d in _disk_docs():
        if d["docId"] in have and not overwrite:
            continue
        doc = read_blob(DOC_KEY + d["docId"]) or {}
        chunks = doc.get("chunks", [])
        if not chunks:
            continue
        await save_document(d["docId"], d.get("doc_name", d["docId"]), d.get("pages", 0), chunks,
                            d.get("embedder", "local"), d.get("bytes", 0), "build")
        done.append(d["docId"])
    return done


async def reindex() -> list[dict]:
    """Re-embed every stored chunk (e.g. after adding the gateway key). Text is kept as is."""
    db = _database()
    out = []
    for doc in await list_documents():
        rows = await db.query("SELECT page, text FROM rag_chunks WHERE doc_id = ? ORDER BY rowid", [doc["docId"]])
        if not rows:
            continue
        vectors, embedder = await embed_texts([r[1] for r in rows])
        out.append(await save_document(
            doc["docId"], doc.get("doc_name", doc["docId"]), doc.get("pages", 0),
            [{"page": r[0], "text": r[1], "embedding": vectors[i]} for i, r in enumerate(rows)],
            embedder, doc.get("bytes", 0), doc.get("source", "upload"),
        ))
    return out


async def ensure_ready() -> None:
    """First use with Turso: import the bundled documents once."""
    global _bootstrapped
    if _bootstrapped:
        return
    db = _database()
    if await db.meta_get("rag_bootstrapped") is None:
        n = await import_build(overwrite=False)
        await db.transaction([db.meta_set_stmt("rag_bootstrapped", now())])
        log("rag", f"bootstrapped {len(n)} bundled documents into Turso")
    _bootstrapped = True


# ── Retrieval ────────────────────────────────────────────────────────────────

def _cosine(a: list[float], b: list[float]) -> float:
    if len(a) != len(b):
        return 0.0
    dot = sum(x * y for x, y in zip(a, b))
    na, nb = math.sqrt(sum(x * x for x in a)), math.sqrt(sum(y * y for y in b))
    return dot / (na * nb) if na and nb else 0.0


async def list_documents(strict: bool = False) -> list[dict]:
    """Documents in the same shape as rag_index.json (+ source, updated_at).

    strict=True (admin) raises on Turso errors; otherwise runtime falls back to the bundled files.
    """
    if use_db():
        try:
            await ensure_ready()
            rows = await _database().query(
                "SELECT doc_id, doc_name, pages, chunks, dim, embedder, bytes, source, updated_at FROM rag_docs ORDER BY rowid")
            keys = ["docId", "doc_name", "pages", "chunks", "dim", "embedder", "bytes", "source", "updated_at"]
            return [dict(zip(keys, r)) for r in rows]
        except Exception as e:
            if strict:
                raise
            log("rag", f"Turso unavailable ({e}); using bundled files", err=True)
    return _disk_docs()


async def _chunks_of(d: dict) -> list[dict]:
    if d.get("source") == "build" and not d.get("updated_at"):
        return (read_blob(DOC_KEY + d["docId"]) or {}).get("chunks", [])
    stamp = d.get("updated_at", "")
    hit = _chunk_cache.get(d["docId"])
    if hit and hit[0] == stamp:
        return hit[1]
    rows = await _database().query("SELECT page, text, embedding FROM rag_chunks WHERE doc_id = ? ORDER BY rowid", [d["docId"]])
    chunks = [{"page": r[0], "text": r[1], "embedding": json.loads(r[2])} for r in rows]
    _chunk_cache[d["docId"]] = (stamp, chunks)
    return chunks


async def retrieve(query: str, doc_id: str = "", top_k: int = TOP_K) -> list[dict]:
    """Top-K most similar chunks across the knowledge base (or one document)."""
    docs = [d for d in await list_documents() if not doc_id or d["docId"] == doc_id]
    query_vecs: dict[str, list[float]] = {}
    scored: list[dict] = []

    for d in docs:
        embedder = d.get("embedder", "local")
        if embedder not in query_vecs:
            query_vecs[embedder] = (await embed_texts([query], embedder))[0][0]
        for ch in await _chunks_of(d):
            scored.append({
                "docId": d["docId"],
                "docName": d.get("doc_name", d["docId"]),
                "page": ch["page"],
                "score": round(_cosine(query_vecs[embedder], ch["embedding"]), 4),
                "text": ch["text"],
            })

    scored.sort(key=lambda m: m["score"], reverse=True)
    return scored[:top_k]


async def stats(strict: bool = False) -> dict:
    docs = await list_documents(strict)
    stamps = [d["updated_at"] for d in docs if d.get("updated_at")]
    generated = max(stamps) if stamps else (read_blob(INDEX_KEY) or {}).get("generated_at")
    return {
        "status": "ok",
        "storage": "turso" if use_db() else "disk",
        "generatedAt": generated,
        "sourceDir": "public/prepare-rag/files/",
        "totalChunks": sum(d.get("chunks", 0) for d in docs),
        "totalPages": sum(d.get("pages", 0) for d in docs),
        "documents": [
            {
                "docId": d["docId"],
                "name": d.get("doc_name", d["docId"]),
                "pages": d.get("pages", 0),
                "chunks": d.get("chunks", 0),
                "bytes": d.get("bytes", 0),
                "embedder": d.get("embedder", "local"),
                "source": d.get("source", "build"),
                "updatedAt": d.get("updated_at") or None,
            }
            for d in docs
        ],
    }