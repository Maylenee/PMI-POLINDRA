"""POST /admin-login - verify credentials on the server, return a signed token.

Body: {"username": str, "password": str}
"""

from typing import Any

from .. import _auth


async def handler(context: Any):
    body = _auth.parse_body(context)
    try:
        token = await _auth.login(str(body.get("username") or ""), str(body.get("password") or ""))
    except _auth.AuthError as e:
        return {"status": "error", "error": str(e)}
    return {"status": "ok", "token": token, "expiresIn": _auth.TOKEN_TTL}
