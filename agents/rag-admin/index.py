"""POST /rag-admin - trigger and manage the RAG knowledge base (admin only).

Body: {"action": ..., "token": ...}
  status                                 documents, storage, whether PMI data changed since the last sync
  sync_data                              rebuild the "pmi-data" document from the live database
  upload  {filename, content_base64}     add a PDF / .txt / .md (same name = replace)
  delete  {docId}
  reindex                                re-embed every chunk (e.g. after adding the gateway key)
  import_build                           re-import the documents bundled with the deploy (agents/_data)
"""

import base64
import binascii
import json
import os
from typing import Any

from .. import _auth, _db, _pmi, _rag

MAX_UPLOAD = 8 * 1024 * 1024
SYNCED_KEY = "rag_data_synced_version"
DATA_DOC_ID = "pmi-data"
DATA_DOC_NAME = "Data PMI (sinkron dari database)"


async def _status() -> dict:
    out = await _rag.stats(strict=True)
    out["dbConfigured"] = _db.enabled()
    out["gatewayConfigured"] = bool(os.getenv("AI_GATEWAY_API_KEY") and os.getenv("AI_GATEWAY_BASE_URL"))
    if _db.enabled():
        version = await _pmi.version()
        if not version:  # first run: seeds the database
            await _pmi.load()
            version = await _pmi.version()
        synced = await _db.meta_get(SYNCED_KEY) or ""
        out["dataVersion"], out["dataSyncedVersion"], out["dataStale"] = version, synced, version != synced
    return out


async def _sync_data() -> dict:
    version = await _pmi.version()  # read first: edits made while embedding keep the "stale" flag on
    data = await _pmi.load()
    if not version:
        version = await _pmi.version()
    chunks = _pmi.build_chunks(data)
    size = len(json.dumps(data, ensure_ascii=False).encode())
    doc = await _rag.ingest(DATA_DOC_ID, DATA_DOC_NAME, 4, chunks, size, "sync")
    await _db.transaction([_db.meta_set_stmt(SYNCED_KEY, version)])
    return doc


async def _upload(body: dict) -> dict:
    filename = os.path.basename(str(body.get("filename") or "").strip())
    if not filename:
        raise ValueError("Nama file wajib diisi.")
    try:
        raw = base64.b64decode(str(body.get("content_base64") or ""), validate=True)
    except (binascii.Error, ValueError):
        raise ValueError("Isi file tidak valid.")
    if not raw:
        raise ValueError("File kosong.")
    if len(raw) > MAX_UPLOAD:
        raise ValueError(f"File terlalu besar (maks {MAX_UPLOAD // 1024 // 1024} MB).")
    low = filename.lower()
    if low.endswith(".pdf"):
        if not raw.startswith(b"%PDF"):
            raise ValueError("Bukan file PDF yang valid.")
        return await _rag.ingest_pdf(filename, raw)
    if low.endswith((".txt", ".md")):
        return await _rag.ingest_text(filename, raw)
    raise ValueError("Format didukung: .pdf, .txt, .md")


async def handler(context: Any):
    body = _auth.parse_body(context)
    action = body.get("action") or "status"
    try:
        _auth.require(body)
        if not _db.enabled():
            if action == "status":
                return await _status()
            return {"status": "error", "error": "Database belum dikonfigurasi (TURSO_DATABASE_URL / TURSO_AUTH_TOKEN)."}

        if action == "status":
            return await _status()

        await _rag.ensure_ready()
        if action == "sync_data":
            result: Any = {"document": await _sync_data()}
        elif action == "upload":
            result = {"document": await _upload(body)}
        elif action == "delete":
            doc_id = str(body.get("docId") or "")
            if not doc_id:
                raise ValueError("docId wajib diisi.")
            result = {"deleted": await _rag.delete_document(doc_id)}
        elif action == "reindex":
            result = {"documents": await _rag.reindex()}
        elif action == "import_build":
            result = {"imported": await _rag.import_build(overwrite=True)}
        else:
            return {"status": "error", "error": f"Aksi tidak dikenal: {action}"}

        return {**result, **await _status()}

    except _auth.AuthError as e:
        return {"status": "error", "code": "auth", "error": str(e)}
    except (ValueError, _db.DbError) as e:
        return {"status": "error", "error": str(e)}
    except Exception as e:
        _rag.log("rag-admin", f"{type(e).__name__}: {e}", err=True)
        return {"status": "error", "error": "Terjadi kesalahan di server."}
