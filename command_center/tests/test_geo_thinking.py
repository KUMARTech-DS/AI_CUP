"""Geo lookups (store locator + market check) ask Gemini 3 to think at LOW effort: the model's default
thinking took 184 s on a store lookup, LOW took 13 s with the same answer."""

import types as pytypes

import pytest
from google import genai
from google.genai import types as gtypes

import gemini_grounded as gg
import vertex_models


def _level(cfg):
    tc = getattr(cfg, "thinking_config", None)
    return getattr(tc, "thinking_level", None) if tc else None


@pytest.fixture(autouse=True)
def _clean_env(monkeypatch):
    for v in ("GEO_THINKING_LEVEL", "GEO_GROUNDING_MODEL", "VERTEX_FALLBACK_MODEL"):
        monkeypatch.delenv(v, raising=False)


def test_default_is_low():
    assert gg.thinking_level() == "LOW"


@pytest.mark.parametrize("raw,expected", [("minimal", "MINIMAL"), ("LOW", "LOW"), (" high ", "HIGH"), ("medium", "MEDIUM"),
                                          ("default", None), ("off", None), ("", "LOW"), ("lw", "LOW")])
def test_setting_values(monkeypatch, raw, expected):
    monkeypatch.setenv("GEO_THINKING_LEVEL", raw)
    assert gg.thinking_level() == expected


def test_applies_to_gemini_3_models_only():
    assert _level(gg.generation_config(gtypes, "gemini-3.5-flash")) is not None
    assert _level(gg.generation_config(gtypes, "gemini-3.5-flash-lite")) is not None
    assert _level(gg.generation_config(gtypes, "gemini-2.5-flash")) is None  # older models have no thinking_level


def test_model_default_when_switched_off(monkeypatch):
    monkeypatch.setenv("GEO_THINKING_LEVEL", "default")
    assert _level(gg.generation_config(gtypes, "gemini-3.5-flash")) is None


def test_search_grounding_and_temperature_are_kept():
    cfg = gg.generation_config(gtypes, "gemini-3.5-flash")
    assert cfg.temperature == 0.2 and cfg.tools and cfg.tools[0].google_search is not None


def test_ask_sends_low_thinking_on_the_default_and_the_fallback_model(monkeypatch):
    """The real ask(): default model busy -> fallback model; both requests carry LOW thinking."""
    from google.api_core import exceptions as gx

    sent = []

    class FakeModels:
        def generate_content(self, model, contents, config):
            sent.append((model, _level(config)))
            if model == "gemini-3.5-flash":
                raise gx.ResourceExhausted("429")
            return pytypes.SimpleNamespace(text="Zara, Indiranagar", candidates=[])

    class FakeClient:
        def __init__(self, **kw):
            self.models = FakeModels()

    monkeypatch.setattr(genai, "Client", FakeClient)
    monkeypatch.setattr(gg, "_override", None)
    monkeypatch.setenv("ENABLE_VERTEX", "true")
    monkeypatch.setenv("GOOGLE_CLOUD_PROJECT", "proj")
    ans = gg.ask("where are the stores?", request_id="t")
    assert ans.text == "Zara, Indiranagar" and ans.model == "gemini-3.5-flash-lite"
    assert sent == [("gemini-3.5-flash", "LOW"), ("gemini-3.5-flash-lite", "LOW")]
