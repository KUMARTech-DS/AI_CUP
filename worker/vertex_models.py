"""Which Gemini model to call, and what to do when it is busy or unavailable.

Default model: gemini-3.5-flash. Fallback: gemini-3.5-flash-lite (same regions, tried when the default
answers 429 / 503 / timeout, or is not available to the project). Override with environment variables:

    VERTEX_MODEL                              the default for extraction
    VERTEX_FALLBACK_MODEL                     the fallback (empty value turns the fallback off)
"""

from __future__ import annotations

import logging
import os
from typing import Any, Callable, TypeVar

log = logging.getLogger("worker")

DEFAULT_MODEL = "gemini-3.5-flash"
DEFAULT_FALLBACK_MODEL = "gemini-3.5-flash-lite"

T = TypeVar("T")


def primary_model(env_name: str = "VERTEX_MODEL") -> str:
    return (os.getenv(env_name) or DEFAULT_MODEL).strip()


def fallback_model() -> str:
    raw = os.getenv("VERTEX_FALLBACK_MODEL")
    return DEFAULT_FALLBACK_MODEL if raw is None else raw.strip()


def model_chain(primary: str) -> list[str]:
    fb = fallback_model()
    return [primary] + ([fb] if fb and fb != primary else [])


def is_transient(exc: BaseException) -> bool:
    """True when another model may succeed: quota/capacity (429), overload (503), timeout, or the
    model is not available to this project. False for bad requests, auth errors and our own bugs."""
    try:
        from google.api_core import exceptions as gx  # type: ignore
    except ImportError:  # pragma: no cover - google libs are always installed in the services
        gx = None
    if gx is not None:
        if isinstance(exc, (gx.ResourceExhausted, gx.TooManyRequests, gx.ServiceUnavailable,
                            gx.DeadlineExceeded, gx.InternalServerError)):
            return True
        if isinstance(exc, gx.NotFound) and "publisher model" in str(exc).lower():
            return True
    code = getattr(exc, "code", None)
    if isinstance(code, int) and code in (429, 500, 503, 504):
        return True
    msg = str(exc).lower()
    return "resource exhausted" in msg or "resource_exhausted" in msg


def call_with_fallback(primary: str, fn: Callable[[str], T], *, request_id: str = "-", label: str = "gemini") -> T:
    """fn(model_name) with the default model, then once with the fallback if the failure is transient."""
    chain = model_chain(primary)
    for i, name in enumerate(chain):
        try:
            return fn(name)
        except Exception as exc:
            if i + 1 < len(chain) and is_transient(exc):
                log.warning("request_id=%s %s model=%s failed (%s: %s); trying fallback %s",
                            request_id, label, name, type(exc).__name__, str(exc)[:120], chain[i + 1])
                continue
            raise
    raise RuntimeError("no Gemini model configured")  # unreachable: chain always has the primary


class AIServiceBusy(RuntimeError):
    """Every configured Gemini model is busy (quota / capacity). The HTTP layer answers 503 "ai_busy"."""
