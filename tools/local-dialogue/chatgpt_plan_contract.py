"""Offline request contract for optional ChatGPT plan inference.

No authentication, credentials, or network I/O belong in this module.
"""
from collections.abc import Sequence

PLAN_SCOPE = "chatgpt.tokens.use.direct"
MAX_MESSAGES = 8
MAX_CONTEXT_BYTES = 16_384


def build_plan_request(
    model: str,
    messages: Sequence[tuple[str, str]],
    *,
    granted_scopes: frozenset[str],
    require_server_output_cap: bool = True,
) -> dict:
    """Build only the documented preview shape; fail closed by default."""
    if (type(granted_scopes) is not frozenset
            or any(type(scope) is not str for scope in granted_scopes)
            or PLAN_SCOPE not in granted_scopes):
        raise PermissionError("ChatGPT plan usage was not granted")
    if require_server_output_cap is not False:
        raise ValueError("This preview cannot enforce a server output-token cap")
    if not isinstance(model, str) or not model.strip() or len(model) > 128:
        raise ValueError("Invalid model")
    if not isinstance(messages, (tuple, list)) or not 1 <= len(messages) <= MAX_MESSAGES:
        raise ValueError("Invalid context length")
    items = []
    remaining = MAX_CONTEXT_BYTES
    for message in messages:
        if not isinstance(message, (tuple, list)) or len(message) != 2:
            raise ValueError("Invalid message")
        role, content = message
        if role not in ("user", "assistant") or not isinstance(content, str) or not content:
            raise ValueError("Only nonempty user and assistant text is accepted")
        if len(content) > remaining:
            raise ValueError("Context byte limit exceeded")
        remaining -= len(content.encode("utf-8"))
        if remaining < 0:
            raise ValueError("Context byte limit exceeded")
        items.append({"role": role, "content": content})
    if items[-1]["role"] != "user":
        raise ValueError("Context must end with user text")
    return {"model": model, "store": False, "stream": True, "input": items}
