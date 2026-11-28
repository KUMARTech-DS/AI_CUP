"""Gemini with Google Search grounding (Vertex AI via the google-genai SDK).

Grounded answers must be shown with their sources and the Google search suggestions chip
(search_entry_html), per the Grounding with Google Search terms.
"""

from __future__ import annotations

import json
import logging
import os
from dataclasses import dataclass, field
from typing import Any, Callable, Optional

import vertex_models

log = logging.getLogger("command_center.gemini_grounded")


class GroundingUnavailable(RuntimeError):
    """Grounded Gemini is switched off, misconfigured or failed."""


@dataclass
class GroundedAnswer:
    text: str
    sources: list[dict[str, str]] = field(default_factory=list)
    search_entry_html: Optional[str] = None
    queries: list[str] = field(default_factory=list)
    model: str = ""


def _env_bool(name: str, default: bool) -> bool:
    v = os.getenv(name)
    if v is None:
        return default
    return v.strip().lower() in {"1", "true", "yes", "on"}


def enabled() -> bool:
    return _env_bool("ENABLE_VERTEX", True) and _env_bool("GEO_GROUNDING_ENABLED", True)


def thinking_level() -> Optional[str]:
    """How hard Gemini 3 "thinks" before answering a Geo lookup (env GEO_THINKING_LEVEL).

    Default LOW: on the same store lookup the model's default thinking took 184 s (65,000 thinking tokens)
    and LOW took 13 s with the identical result. Allowed: minimal | low | medium | high; "default" keeps the
    model's own default. MINIMAL is faster still but changed the answer in our test, so it is not the default.
    Unset, empty or misspelled values give LOW (a typo must not silently bring back the slow behaviour)."""
    raw = (os.getenv("GEO_THINKING_LEVEL") or "low").strip().lower()
    if raw in {"default", "model", "none", "off"}:
        return None
    return raw.upper() if raw in {"minimal", "low", "medium", "high"} else "LOW"


def generation_config(types: Any, model: str) -> Any:
    """Search-grounded request settings; the thinking level only applies to Gemini 3 models."""
    kw: dict[str, Any] = {"tools": [types.Tool(google_search=types.GoogleSearch())], "temperature": 0.2}
    level = thinking_level()
    if level and model.startswith("gemini-3"):
        kw["thinking_config"] = types.ThinkingConfig(thinking_level=level)
    return types.GenerateContentConfig(**kw)


def model_name() -> str:
    return vertex_models.primary_model("GEO_GROUNDING_MODEL")


# Test hook: replaces the Vertex call; receives the prompt, returns a GroundedAnswer.
_override: Optional[Callable[[str], GroundedAnswer]] = None


def _extract(resp: Any, model: str) -> GroundedAnswer:
    text = getattr(resp, "text", None) or ""
    sources: list[dict[str, str]] = []
    entry_html = None
    queries: list[str] = []
    for cand in getattr(resp, "candidates", None) or []:
        if not text:
            parts = getattr(getattr(cand, "content", None), "parts", None) or []
            text = "\n".join(p.text for p in parts if getattr(p, "text", None))
        gm = getattr(cand, "grounding_metadata", None)
        if not gm:
            continue
        for chunk in getattr(gm, "grounding_chunks", None) or []:
            web = getattr(chunk, "web", None)
            uri = getattr(web, "uri", None) if web else None
            if uri and all(s["url"] != uri for s in sources):
                sources.append({"title": str(getattr(web, "title", "") or uri)[:160], "url": str(uri)})
        sep = getattr(gm, "search_entry_point", None)
        if sep is not None and getattr(sep, "rendered_content", None):
            entry_html = str(sep.rendered_content)
        queries += [str(q) for q in (getattr(gm, "web_search_queries", None) or [])]
        break
    return GroundedAnswer(text=text.strip(), sources=sources[:12], search_entry_html=entry_html,
                          queries=queries[:8], model=model)


def ask(prompt: str, *, request_id: str = "-") -> GroundedAnswer:
    """One grounded generation. Raises GroundingUnavailable on any failure."""
    if _override is not None:
        return _override(prompt)
    if not enabled():
        raise GroundingUnavailable("grounding disabled")
    project = os.getenv("GOOGLE_CLOUD_PROJECT") or os.getenv("GCP_PROJECT") or ""
    if not project:
        raise GroundingUnavailable("GOOGLE_CLOUD_PROJECT not set")
    model = model_name()
    location = os.getenv("GEO_GROUNDING_LOCATION", "global")
    try:
        from google import genai  # type: ignore
        from google.genai import types  # type: ignore
    except ImportError as exc:
        raise GroundingUnavailable(f"google-genai not installed: {exc}") from exc
    used = {"model": model}
    try:
        client = genai.Client(vertexai=True, project=project, location=location)

        def _one(name: str) -> Any:
            used["model"] = name
            return client.models.generate_content(
                model=name,
                contents=prompt,
                config=generation_config(types, name),
            )

        resp = vertex_models.call_with_fallback(model, _one, request_id=request_id, label="grounded")
        model = used["model"]  # the model that actually answered (the fallback if the default was busy)
    except Exception as exc:
        log.exception("request_id=%s grounded call failed model=%s location=%s", request_id, model, location)
        raise GroundingUnavailable(f"grounded call failed: {exc}") from exc
    answer = _extract(resp, model)
    if not answer.text:
        raise GroundingUnavailable("empty grounded response")
    log.info("request_id=%s grounded ok model=%s sources=%s", request_id, model, len(answer.sources))
    return answer


def parse_json(text: str) -> Any:
    """Grounding cannot force a JSON response format, so pull the first JSON value out of the text."""
    raw = (text or "").strip()
    if raw.startswith("```"):
        raw = raw.strip("`")
        if raw.lower().startswith("json"):
            raw = raw[4:]
    starts = [i for i in (raw.find("{"), raw.find("[")) if i >= 0]
    if not starts:
        raise ValueError("no JSON in grounded response")
    start = min(starts)
    end = raw.rfind("}" if raw[start] == "{" else "]")
    if end <= start:
        raise ValueError("unterminated JSON in grounded response")
    return json.loads(raw[start : end + 1])
