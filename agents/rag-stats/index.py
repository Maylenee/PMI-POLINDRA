"""POST /rag-stats - knowledge base documents and statistics.

The EdgeOne agents runtime is POST-only and needs a JSON body, so the frontend
sends `{}`. Replaces the old /rag-files and /rag-stats pair.
"""

from typing import Any

from .. import _rag


async def handler(context: Any):
    try:
        return await _rag.stats()
    except Exception as e:
        _rag.log("rag-stats", f"failed: {e}", err=True)
        return {"status": "error", "error": str(e)}
