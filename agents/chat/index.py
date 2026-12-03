"""POST /chat - streaming RAG chat."""

from typing import Any, AsyncGenerator

from .. import _rag
from .._agent import parse_body, sse, stream_chat


async def handler(context: Any) -> AsyncGenerator[str, None]:
    message = (parse_body(context).get("message") or "").strip()
    if not message:
        yield sse({"type": "error", "errorText": "'message' is required"})
        return

    async for chunk in stream_chat(message, context):
        yield chunk
