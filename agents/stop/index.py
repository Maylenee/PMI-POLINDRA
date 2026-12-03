"""POST /stop - abort the active agent run of a conversation."""

from typing import Any

from .._agent import parse_body


async def handler(context: Any):
    conversation_id = parse_body(context).get("conversation_id", "")
    if not conversation_id:
        return {"error": "Missing conversation_id"}

    result = context.utils.abort_active_run(conversation_id)
    aborted = bool(getattr(result, "aborted", False)) if result else False
    return {
        "status": "aborting" if aborted else "idle",
        "conversationId": conversation_id,
        "aborted": aborted,
    }
