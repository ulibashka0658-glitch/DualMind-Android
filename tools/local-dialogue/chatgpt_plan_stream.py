"""Offline Responses SSE consumer; it does not open or retry a connection."""
import json
from collections.abc import Callable, Iterable

MAX_WIRE_BYTES = 512 * 1024
MAX_TEXT_BYTES = 16_384


class PlanStreamError(ValueError):
    """The stream did not produce a usable completed text response."""


def collect_plan_text(
    chunks: Iterable[bytes], *, cancelled: Callable[[], bool] = lambda: False
) -> str:
    """Accept a single text component with a matching completed message."""
    pending = bytearray()
    data = []
    event_name = None
    wire_bytes = text_bytes = 0
    parts = []
    item_id = None
    last_sequence = -1
    source = iter(chunks)
    while True:
        if cancelled():
            raise PlanStreamError("stream cancelled")
        try:
            chunk = next(source)
        except StopIteration:
            break
        except OSError as exc:
            raise PlanStreamError("stream interrupted") from exc
        if not isinstance(chunk, bytes) or len(chunk) > MAX_WIRE_BYTES - wire_bytes:
            raise PlanStreamError("invalid or oversized stream")
        wire_bytes += len(chunk)
        lines = chunk.split(b"\n")
        if len(lines) == 1:
            pending.extend(chunk)
            continue
        if pending:
            pending.extend(lines[0])
            lines[0] = bytes(pending)
        pending = bytearray(lines.pop())
        for raw in lines:
            if cancelled():
                raise PlanStreamError("stream cancelled")
            line = raw.removesuffix(b"\r")
            if line.startswith(b"data:"):
                value = line[5:]
                data.append(value[1:] if value.startswith(b" ") else value)
                continue
            if line.startswith(b"event:"):
                event_name = line[6:].strip()
                continue
            if line:
                continue
            if not data:
                event_name = None
                continue
            try:
                payload = json.loads(b"\n".join(data).decode("utf-8"))
            except (ValueError, RecursionError) as exc:
                raise PlanStreamError("malformed event") from exc
            data.clear()
            kind = payload.get("type") if isinstance(payload, dict) else None
            if (not isinstance(kind, str)
                    or (event_name is not None and kind != event_name.decode("ascii", "replace"))):
                raise PlanStreamError("event type mismatch")
            event_name = None
            if kind in {"error", "response.failed", "response.incomplete", "response.cancelled",
                        "response.refusal.delta", "response.refusal.done"}:
                raise PlanStreamError("response did not complete as text")
            if kind in {"response.output_text.delta", "response.completed"}:
                sequence = payload.get("sequence_number")
                if type(sequence) is not int or sequence <= last_sequence:
                    raise PlanStreamError("invalid event order")
                last_sequence = sequence
            if kind == "response.output_text.delta":
                incoming_id = payload.get("item_id")
                output_index = payload.get("output_index")
                content_index = payload.get("content_index")
                if (not isinstance(incoming_id, str) or not incoming_id
                        or type(output_index) is not int or output_index != 0
                        or type(content_index) is not int or content_index != 0
                        or (item_id is not None and incoming_id != item_id)):
                    raise PlanStreamError("unsupported text stream component")
                item_id = incoming_id
                delta = payload.get("delta")
                if not isinstance(delta, str):
                    raise PlanStreamError("invalid text delta")
                try:
                    text_bytes += len(delta.encode("utf-8"))
                except UnicodeError as exc:
                    raise PlanStreamError("invalid text delta") from exc
                if text_bytes > MAX_TEXT_BYTES:
                    raise PlanStreamError("local text byte limit exceeded")
                parts.append(delta)
            if kind == "response.completed":
                response = payload.get("response")
                if (not isinstance(response, dict) or response.get("status") != "completed"
                        or not any(parts)):
                    raise PlanStreamError("no completed text")
                output = response.get("output")
                if not isinstance(output, list) or len(output) != 1:
                    raise PlanStreamError("expected one output message")
                item = output[0]
                if (not isinstance(item, dict) or item.get("type") != "message"
                        or item.get("role") != "assistant" or item.get("id") != item_id
                        or item.get("status") != "completed"):
                    raise PlanStreamError("final output message does not match stream")
                content = item.get("content")
                if not isinstance(content, list) or len(content) != 1:
                    raise PlanStreamError("expected one output text component")
                result = "".join(parts)
                final = content[0]
                if (not isinstance(final, dict) or final.get("type") != "output_text"
                        or final.get("text") != result):
                    raise PlanStreamError("final text does not match stream")
                return result
    raise PlanStreamError("stream ended without completion")
