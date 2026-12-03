"""Server-side admin auth: credentials from env, stateless HMAC-signed bearer token.

Env:
  ADMIN_USERNAME   default "admin"
  ADMIN_PASSWORD   required. Without it, login is refused.
Changing ADMIN_PASSWORD invalidates all issued tokens.
"""

import asyncio
import base64
import hashlib
import hmac
import json
import os
import time
from typing import Any, Optional

TOKEN_TTL = 12 * 3600


class AuthError(Exception):
    pass


def parse_body(context: Any) -> dict:
    body = context.request.body
    if isinstance(body, (bytes, bytearray)):
        body = body.decode("utf-8", errors="replace")
    if isinstance(body, str):
        try:
            body = json.loads(body)
        except json.JSONDecodeError:
            body = {}
    return body if isinstance(body, dict) else {}


def _key() -> bytes:
    pw = os.getenv("ADMIN_PASSWORD", "")
    return hashlib.sha256(("pmi-admin|" + pw).encode()).digest()


def _b64(b: bytes) -> str:
    return base64.urlsafe_b64encode(b).decode().rstrip("=")


def _unb64(s: str) -> bytes:
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


def _sign(payload: str) -> str:
    return _b64(hmac.new(_key(), payload.encode(), hashlib.sha256).digest())


async def login(username: str, password: str) -> str:
    expected_pw = os.getenv("ADMIN_PASSWORD", "")
    if not expected_pw:
        raise AuthError("ADMIN_PASSWORD belum diatur di environment server.")
    expected_user = os.getenv("ADMIN_USERNAME", "admin")
    ok_user = hmac.compare_digest(username.encode(), expected_user.encode())
    ok_pw = hmac.compare_digest(password.encode(), expected_pw.encode())
    if not (ok_user and ok_pw):
        await asyncio.sleep(0.6)  # slow down guessing
        raise AuthError("Username atau password salah.")
    payload = _b64(json.dumps({"u": expected_user, "exp": int(time.time()) + TOKEN_TTL}).encode())
    return f"{payload}.{_sign(payload)}"


def require(body: dict[str, Any]) -> str:
    """Validate body['token']; return the username or raise AuthError."""
    token = str(body.get("token") or "")
    if not os.getenv("ADMIN_PASSWORD"):
        raise AuthError("ADMIN_PASSWORD belum diatur di environment server.")
    payload, _, sig = token.partition(".")
    if not payload or not hmac.compare_digest(sig, _sign(payload)):
        raise AuthError("Sesi tidak valid. Silakan masuk lagi.")
    try:
        data: Optional[dict] = json.loads(_unb64(payload))
    except (ValueError, json.JSONDecodeError):
        data = None
    if not data or int(data.get("exp", 0)) < time.time():
        raise AuthError("Sesi berakhir. Silakan masuk lagi.")
    return str(data.get("u", ""))
