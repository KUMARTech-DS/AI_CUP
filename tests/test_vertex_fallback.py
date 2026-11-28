"""Extraction worker + similarity service: Gemini default/fallback model, 'AI busy' and 'unsupported image'
errors. Vertex is replaced by stand-ins, so nothing here calls Google."""

import sys
import types

import pytest
from google.api_core import exceptions as gx

from worker import vertex_extract as vx
from worker import vertex_models as wm
from worker.gcs_io import GcsImage
from worker.settings import settings as worker_settings

OK_JSON = '{"commodity_type": "shirt", "primary_color": "red"}'
IMAGE = GcsImage(bucket="b", object_key="k.jpg", gs_uri="gs://b/k.jpg", content_type="image/jpeg", data=b"x", size_bytes=1)


class _Part:
    @staticmethod
    def from_uri(uri, mime_type=None):
        return ("uri", uri)

    @staticmethod
    def from_data(data=None, mime_type=None):
        return ("inline", data)


def _fake_model_class(behaviour, log):
    """behaviour(model_name, part_kind) -> response text, or raises."""
    class FakeModel:
        def __init__(self, name):
            self.name = name

        def generate_content(self, parts, generation_config=None):
            kind = parts[1][0]
            log.append((self.name, kind))
            out = behaviour(self.name, kind)
            return types.SimpleNamespace(text=out, candidates=[])

    return FakeModel


@pytest.fixture
def vertex(monkeypatch):
    monkeypatch.setattr(worker_settings, "ENABLE_VERTEX", True)
    monkeypatch.setattr(worker_settings, "PROJECT_ID", "proj")
    monkeypatch.setattr(vx.vertexai, "init", lambda **k: None)
    monkeypatch.setattr(vx, "Part", _Part)
    monkeypatch.delenv("VERTEX_MODEL", raising=False)
    monkeypatch.delenv("VERTEX_FALLBACK_MODEL", raising=False)


def test_default_is_gemini_35_flash_and_fallback_is_flash_lite(vertex):
    assert wm.primary_model() == "gemini-3.5-flash"
    assert wm.model_chain("gemini-3.5-flash") == ["gemini-3.5-flash", "gemini-3.5-flash-lite"]


def test_extraction_uses_the_default_model(vertex, monkeypatch):
    log = []
    monkeypatch.setattr(vx, "GenerativeModel", _fake_model_class(lambda n, k: OK_JSON, log))
    out = vx.extract_attributes(IMAGE)
    assert log == [("gemini-3.5-flash", "uri")]
    assert out["model_version"] == "gemini-3.5-flash"


def test_busy_default_model_switches_to_flash_lite_without_the_inline_retry(vertex, monkeypatch):
    log = []

    def behaviour(name, kind):
        if name == "gemini-3.5-flash":
            raise gx.ResourceExhausted("429 Resource exhausted")
        return OK_JSON

    monkeypatch.setattr(vx, "GenerativeModel", _fake_model_class(behaviour, log))
    out = vx.extract_attributes(IMAGE)
    # one try on each model, both by GCS link: quota errors never trigger the (pointless) inline-bytes retry
    assert log == [("gemini-3.5-flash", "uri"), ("gemini-3.5-flash-lite", "uri")]
    assert out["model_version"] == "gemini-3.5-flash-lite"


def test_both_models_busy_raises_ai_busy(vertex, monkeypatch):
    log = []
    monkeypatch.setattr(vx, "GenerativeModel", _fake_model_class(lambda n, k: (_ for _ in ()).throw(gx.ResourceExhausted("429")), log))
    with pytest.raises(wm.AIServiceBusy):
        vx.extract_attributes(IMAGE)
    assert [m for m, _ in log] == ["gemini-3.5-flash", "gemini-3.5-flash-lite"]


def test_a_gcs_link_problem_still_falls_back_to_inline_bytes(vertex, monkeypatch):
    log = []

    def behaviour(name, kind):
        if kind == "uri":
            raise gx.InvalidArgument("cannot read gs uri")
        return OK_JSON

    monkeypatch.setattr(vx, "GenerativeModel", _fake_model_class(behaviour, log))
    vx.extract_attributes(IMAGE)
    assert log == [("gemini-3.5-flash", "uri"), ("gemini-3.5-flash", "inline")]


def test_model_not_available_to_the_project_uses_the_fallback(vertex, monkeypatch):
    log = []

    def behaviour(name, kind):
        if name == "gemini-3.5-flash":
            raise gx.NotFound("404 Publisher model `projects/p/.../gemini-3.5-flash` was not found")
        return OK_JSON

    monkeypatch.setattr(vx, "GenerativeModel", _fake_model_class(behaviour, log))
    assert vx.extract_attributes(IMAGE)["model_version"] == "gemini-3.5-flash-lite"


def test_extract_endpoint_answers_503_ai_busy(monkeypatch):
    from fastapi import HTTPException
    from worker import main as wmain

    def busy(_body):
        raise wm.AIServiceBusy("The AI service is busy right now")

    monkeypatch.setattr(wmain, "run_extraction", busy)
    with pytest.raises(HTTPException) as e:
        wmain.extract_http(wmain.ExtractRequest(gcs_object_key="k"))
    assert e.value.status_code == 503 and e.value.detail.startswith("ai_busy")


# ------------------------------------------------------------------ similarity (embeddings)
from similarity import embed as emb  # noqa: E402
from similarity.gcs_io import GcsImage as SimImage  # noqa: E402
from similarity.settings import settings as sim_settings  # noqa: E402

SIM_IMAGE = SimImage(bucket="b", object_key="k.heic", gs_uri="gs://b/k.heic", content_type="image/jpeg",
                     data=b"x", size_bytes=1, metadata={})


@pytest.fixture
def embedder(monkeypatch):
    """Fake vertexai + vertexai.vision_models; the test sets `behaviour` to script get_embeddings."""
    state = {"calls": 0, "behaviour": lambda n: types.SimpleNamespace(image_embedding=[0.1, 0.2])}

    class FakeImage:
        @staticmethod
        def load_from_file(uri):
            return object()

        def __init__(self, image_bytes=None):
            pass

    class FakeModel:
        @staticmethod
        def from_pretrained(name):
            return FakeModel()

        def get_embeddings(self, image=None, dimension=None):
            state["calls"] += 1
            return state["behaviour"](state["calls"])

    vertexai = types.ModuleType("vertexai")
    vertexai.init = lambda **k: None
    vision = types.ModuleType("vertexai.vision_models")
    vision.Image, vision.MultiModalEmbeddingModel = FakeImage, FakeModel
    monkeypatch.setitem(sys.modules, "vertexai", vertexai)
    monkeypatch.setitem(sys.modules, "vertexai.vision_models", vision)
    monkeypatch.setattr(sim_settings, "ENABLE_VERTEX", True)
    monkeypatch.setattr(sim_settings, "PROJECT_ID", "proj")
    monkeypatch.setattr(emb, "RETRY_DELAY_SEC", 0)
    return state


def test_heic_is_reported_as_unsupported_not_as_a_generic_failure(embedder):
    def heif(_n):
        raise gx.InvalidArgument("400 Multimodal embedding failed with the following error: Unsupported image content with type: HEIF")

    embedder["behaviour"] = heif
    with pytest.raises(emb.UnsupportedImage) as e:
        emb.embed_image(SIM_IMAGE)
    assert str(e.value).startswith("unsupported_image") and isinstance(e.value, ValueError)  # -> HTTP 400
    assert embedder["calls"] == 1  # not retried


def test_embedding_busy_once_is_retried(embedder):
    def flaky(n):
        if n == 1:
            raise gx.ResourceExhausted("429")
        return types.SimpleNamespace(image_embedding=[0.5, 0.5])

    embedder["behaviour"] = flaky
    vec, _model = emb.embed_image(SIM_IMAGE)
    assert vec == [0.5, 0.5] and embedder["calls"] == 2


def test_embedding_busy_twice_reports_ai_busy(embedder):
    def busy(_n):
        raise gx.ResourceExhausted("429")

    embedder["behaviour"] = busy
    with pytest.raises(emb.AIServiceBusy) as e:
        emb.embed_image(SIM_IMAGE)
    assert str(e.value).startswith("ai_busy") and isinstance(e.value, RuntimeError)  # -> HTTP 503
    assert embedder["calls"] == 2
