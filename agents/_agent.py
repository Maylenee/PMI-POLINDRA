"""Agent definition (model, prompt, retrieve tool) and SSE streaming."""

import asyncio
import concurrent.futures
import json
import os
import traceback
import uuid
from typing import Annotated, Any, AsyncGenerator

import httpx
from agents import Agent, OpenAIChatCompletionsModel, Runner, function_tool
from dotenv import load_dotenv
from openai import AsyncOpenAI
from openai.types.responses import ResponseTextDeltaEvent

from . import _rag
from ._auth import parse_body  # noqa: F401  (re-exported for chat/stop)

load_dotenv()

# ── Model ────────────────────────────────────────────────────────────────────

def _make_model(prefix: str = "AI_GATEWAY") -> "OpenAIChatCompletionsModel | None":
    """Build a model from <prefix>_API_KEY / _BASE_URL / _MODEL. Returns None if the key is unset."""
    key = os.getenv(f"{prefix}_API_KEY", "")
    if prefix != "AI_GATEWAY" and not key:
        return None
    return OpenAIChatCompletionsModel(
        model=os.getenv(f"{prefix}_MODEL", os.getenv("AI_GATEWAY_MODEL", "@makers/deepseek-v4-flash")),
        openai_client=AsyncOpenAI(
            api_key=key,
            base_url=os.getenv(f"{prefix}_BASE_URL", os.getenv("AI_GATEWAY_BASE_URL", "")),
            http_client=httpx.AsyncClient(timeout=httpx.Timeout(connect=30, read=300, write=30, pool=30)),
        ),
    )


_model = _make_model()
# Optional backup gateway: set AI_GATEWAY_FALLBACK_API_KEY (+ _BASE_URL / _MODEL) in .env.
_fallback_model = _make_model("AI_GATEWAY_FALLBACK")


def friendly_error(e: Exception) -> str:
    """Turn provider errors into a message the chat user can act on."""
    code = getattr(e, "status_code", None)
    if code == 402:
        return "Kuota layanan AI habis. Hubungi admin untuk mengisi kuota atau mengganti API key."
    if code == 401:
        return "API key layanan AI tidak valid. Hubungi admin."
    if code == 429:
        return "Layanan AI sedang sibuk atau terkena batas laju. Coba lagi sebentar lagi."
    if code == 404:
        return "Model atau endpoint AI tidak ditemukan. Hubungi admin untuk memeriksa konfigurasi."
    return f"{type(e).__name__}: {e}"


# ── Tool ─────────────────────────────────────────────────────────────────────


def _run(coro):
    """Run a coroutine from a sync tool, even when an event loop is already running."""
    try:
        asyncio.get_running_loop()
    except RuntimeError:
        return asyncio.run(coro)
    with concurrent.futures.ThreadPoolExecutor(max_workers=1) as ex:
        return ex.submit(asyncio.run, coro).result()


@function_tool
def retrieve(
    query: Annotated[str, "The user's question in natural language"],
    doc_id: Annotated[str, "Optional document ID to restrict the search. Empty = whole knowledge base."] = "",
) -> str:
    """Semantic search: returns the top-K most relevant text chunks (with document and page).

    Call this first for any question about PMI. Answer only from the returned chunks.
    """
    _rag.log("tools", f'retrieve query="{query}" doc_id="{doc_id}"')

    async def go() -> str:
        if not await _rag.list_documents():
            return json.dumps({"error": "Knowledge base is empty. Ask the admin to add documents or sync the PMI data."})
        matches = await _rag.retrieve(query, doc_id)
        return json.dumps({"query": query, "docId": doc_id or None, "matches": matches}, ensure_ascii=False)

    return _run(go())


# ── Agent ────────────────────────────────────────────────────────────────────


async def _catalog() -> str:
    docs = await _rag.list_documents()
    if not docs:
        return "Available documents: none (the knowledge base is empty)."
    return "Available documents:\n" + "\n".join(f"- doc_id={d['docId']!r}: {d['doc_name']}" for d in docs)


PROMPT = """You are the assistant for the Program Magang Industri (PMI) of Politeknik Negeri Indramayu (POLINDRA).
You answer from the knowledge base only: the PMI guidebook (procedures, requirements, evaluation, report format)
and the current PMI data (industries, students, supervisors, seminar schedule), plus any document the admin added.

{catalog}

Workflow:
1. For any PMI question, call `retrieve(query, doc_id?)` first. Pass doc_id only when the question clearly targets one document.
2. Answer strictly from the returned chunks. If they are not enough, rephrase and retry once without doc_id.
3. If the question has nothing to do with PMI or POLINDRA internships, say so briefly and invite a PMI question. Do not search.

Rules:
- Reply in the user's language (usually Indonesian). Be concise; use lists or tables only when they help.
- Do not write citations like [Doc, p.3]; the interface shows source cards itself.
- If sources conflict, say so plainly. If nothing relevant is found, say so. Never invent names, numbers, dates or pages.
- If a tool call fails, explain briefly and ask the user to try again."""


async def _instructions(_ctx: Any, _agent: Any) -> str:
    """Built per run, so documents the admin adds or removes show up without a redeploy."""
    try:
        catalog = await _catalog()
    except Exception as e:
        _rag.log("agent", f"catalog unavailable: {e}", err=True)
        catalog = "Available documents: unknown."
    return PROMPT.format(catalog=catalog)


def _build_agent(model) -> Agent:
    return Agent(name="PMI Assistant", instructions=_instructions, tools=[retrieve], model=model)


rag_agent = _build_agent(_model)
rag_agent_fallback = _build_agent(_fallback_model) if _fallback_model else None

# ── Streaming (UIMessageStream-style SSE consumed by src/api.ts) ─────────────


def sse(data: dict) -> str:
    return f"data: {json.dumps(data, ensure_ascii=False)}\n\n"


async def _stream_once(agent: Agent, message: str, context: Any, session: Any, max_turns: int) -> AsyncGenerator[str, None]:
    cancel = context.request.signal
    result = Runner.run_streamed(agent, input=message, max_turns=max_turns, session=session)
    yield sse({"type": "start", "messageId": f"msg_{uuid.uuid4().hex[:12]}"})
    text_id = None

    async for event in result.stream_events():
        if cancel is not None and hasattr(cancel, "is_set") and cancel.is_set():
            yield sse({"type": "finish", "stopped": True})
            return

        if event.type == "raw_response_event" and isinstance(event.data, ResponseTextDeltaEvent):
            if event.data.delta:
                if not text_id:
                    text_id = f"txt_{uuid.uuid4().hex[:12]}"
                    yield sse({"type": "text-start", "id": text_id})
                yield sse({"type": "text-delta", "id": text_id, "delta": event.data.delta})

        elif event.type == "run_item_stream_event":
            item = event.item
            if event.name == "tool_called":
                if text_id:
                    yield sse({"type": "text-end", "id": text_id})
                    text_id = None
                raw = getattr(item, "raw_item", None)
                if raw:
                    args = getattr(raw, "arguments", "") or ""
                    try:
                        parsed = json.loads(args) if args else {}
                    except json.JSONDecodeError:
                        parsed = {"_raw": args}
                    yield sse({
                        "type": "tool-input-available",
                        "toolCallId": getattr(raw, "call_id", "") or getattr(raw, "id", "") or "",
                        "toolName": getattr(raw, "name", "") or "",
                        "input": parsed,
                    })
            elif event.name == "tool_output":
                output = getattr(item, "output", None)
                if isinstance(output, str):
                    try:
                        output = json.loads(output)
                    except json.JSONDecodeError:
                        pass
                raw = getattr(item, "raw_item", None)
                call_id = raw.get("call_id", "") if isinstance(raw, dict) else getattr(raw, "call_id", "")
                yield sse({"type": "tool-output-available", "toolCallId": call_id, "output": output})

    if text_id:
        yield sse({"type": "text-end", "id": text_id})
    yield sse({"type": "finish"})


async def stream_chat(message: str, context: Any, max_turns: int = 6) -> AsyncGenerator[str, None]:
    session = None
    if context.conversation_id:
        try:
            session = context.store.openai_session(context.conversation_id)
        except Exception as e:
            _rag.log("chat", f"session unavailable: {e}", err=True)

    agents_to_try = [rag_agent] + ([rag_agent_fallback] if rag_agent_fallback else [])
    for n, agent in enumerate(agents_to_try):
        emitted = False
        try:
            async for chunk in _stream_once(agent, message, context, session, max_turns):
                if '"type": "start"' not in chunk:  # "start" is sent before the first model call
                    emitted = True
                yield chunk
            return
        except Exception as e:
            _rag.log("chat", f"{type(e).__name__}: {e}\n{traceback.format_exc()}", err=True)
            code = getattr(e, "status_code", None)
            can_retry = n + 1 < len(agents_to_try) and code in (402, 429) and not emitted
            if can_retry:
                _rag.log("chat", f"primary gateway failed ({code}); retrying with fallback gateway", err=True)
                continue
            yield sse({"type": "error", "errorText": friendly_error(e)})
            return