"""POST /pmi-data - PMI data (industri, mahasiswa, pembimbing, kelompok) in Turso.

Body: {"action": ..., ...}
  get                              public. -> {data, storage, version}
  upsert  {kind, row, token}       admin.  add or update one row
  delete  {kind, id, token}        admin.
  replace {data, token}            admin.  replace everything (JSON import)
"""

from typing import Any

from .. import _auth, _db, _pmi, _rag


async def handler(context: Any):
    body = _auth.parse_body(context)
    action = body.get("action") or "get"
    try:
        if action == "get":
            if not _db.enabled():
                return {"status": "ok", "storage": "none", "data": None, "version": ""}
            return {"status": "ok", "storage": "turso", "data": await _pmi.load(), "version": await _pmi.version()}

        _auth.require(body)
        if not _db.enabled():
            return {"status": "error", "error": "Database belum dikonfigurasi (TURSO_DATABASE_URL / TURSO_AUTH_TOKEN)."}

        if action == "upsert":
            await _pmi.upsert(body.get("kind"), body.get("row"))
        elif action == "delete":
            await _pmi.delete(body.get("kind"), body.get("id"))
        elif action == "replace":
            await _pmi.replace_all(body.get("data"))
        else:
            return {"status": "error", "error": f"Aksi tidak dikenal: {action}"}
        return {"status": "ok", "version": await _pmi.version()}

    except _auth.AuthError as e:
        return {"status": "error", "code": "auth", "error": str(e)}
    except (ValueError, _db.DbError) as e:
        return {"status": "error", "error": str(e)}
    except Exception as e:
        _rag.log("pmi-data", f"{type(e).__name__}: {e}", err=True)
        return {"status": "error", "error": "Terjadi kesalahan di server."}
