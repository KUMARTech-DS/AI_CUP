"""Upload rules (JPG/PNG, at least 3 images), retry on a busy AI service, clear failure messages,
and the Gemini default/fallback model choice."""

import io
import urllib.error

import pytest
from google.api_core import exceptions as gx

import brand_campaign as bc
import campaign_jobs as jobs
import campaign_service as svc
import vertex_models as vm

ADMIN = {"role": "admin", "username": "admin1"}
JPG = b"\xff\xd8\xff\xe0" + b"0" * 16
PNG = b"\x89PNG\r\n\x1a\n" + b"0" * 16
HEIC = b"\x00\x00\x00\x18ftypheic" + b"0" * 16


def _imgs(*datas, ctype="image/jpeg"):
    return [svc.ImageInput(f"f{i}.img", ctype, d) for i, d in enumerate(datas)]


def _validate(images):
    return svc.validate_submission(ADMIN, images, brand_name="Zara", pin_codes=["560008"],
                                   age_group=None, gender=None, rfm_segment=None)


# ---------------------------------------------------------------- upload rules
def test_jpg_and_png_are_accepted_by_content_not_by_name():
    sub = _validate(_imgs(JPG, PNG, JPG))
    assert len(sub.images) == 3


def test_heic_is_refused_with_a_clear_message_even_if_labelled_as_an_image():
    with pytest.raises(svc.ServiceError) as e:
        _validate(_imgs(JPG, JPG, HEIC, ctype="image/heic"))
    assert e.value.status == 400
    assert "JPG and PNG" in e.value.public and "HEIC" in e.value.public and "f2.img" in e.value.public


@pytest.mark.parametrize("n", [1, 2])
def test_fewer_than_three_images_are_refused(n):
    with pytest.raises(svc.ServiceError) as e:
        _validate(_imgs(*([JPG] * n)))
    assert f"at least 3" in e.value.public.lower() and f"you uploaded {n}" in e.value.public


def test_minimum_is_configurable(monkeypatch):
    monkeypatch.setenv("MIN_SKU_IMAGES", "1")
    assert len(_validate(_imgs(JPG)).images) == 1
    monkeypatch.setenv("MIN_SKU_IMAGES", "junk")
    assert svc.min_sku_images() == 3


# ---------------------------------------------------------------- retry + classification
class _Resp:
    def __init__(self, body=b'{"ok": true}'):
        self._b = body

    def read(self):
        return self._b

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


def _http_error(code, body):
    return urllib.error.HTTPError("http://x", code, "err", {}, io.BytesIO(body.encode()))


@pytest.fixture
def fast_retries(monkeypatch):
    monkeypatch.setenv("PIPELINE_RETRY_DELAYS", "0,0")
    monkeypatch.setattr(svc.time, "sleep", lambda s: None)


def _script(monkeypatch, *outcomes):
    calls = {"n": 0}

    def fake(req, timeout=0):
        o = outcomes[min(calls["n"], len(outcomes) - 1)]
        calls["n"] += 1
        o = o() if callable(o) else o  # factories give a fresh error (its body can only be read once)
        if isinstance(o, Exception):
            raise o
        return o

    monkeypatch.setattr("urllib.request.urlopen", fake)
    return calls


def test_busy_service_is_retried_then_succeeds(monkeypatch, fast_retries):
    calls = _script(monkeypatch, lambda: _http_error(503, '{"detail":"ai_busy: busy"}'), lambda: _http_error(429, "slow down"), _Resp())
    assert svc._post_json("http://x", lambda: {}, token=None, timeout=5) == {"ok": True}
    assert calls["n"] == 3


def test_still_busy_after_the_retries_raises_busy(monkeypatch, fast_retries):
    calls = _script(monkeypatch, lambda: _http_error(503, "ai_busy: busy"))
    with pytest.raises(svc.PipelineError) as e:
        svc._post_json("http://x", lambda: {}, token=None, timeout=5)
    assert e.value.kind == "busy" and calls["n"] == 3  # first try + 2 retries


def test_unsupported_format_is_not_retried(monkeypatch, fast_retries):
    calls = _script(monkeypatch, lambda: _http_error(400, "unsupported_image: only JPG and PNG images can be compared"))
    with pytest.raises(svc.PipelineError) as e:
        svc._post_json("http://x", lambda: {}, token=None, timeout=5)
    assert e.value.kind == "unsupported" and calls["n"] == 1


def test_plain_503_without_the_marker_is_not_called_busy(monkeypatch, fast_retries):
    calls = _script(monkeypatch, lambda: _http_error(503, "DATABASE_URL not set"))
    with pytest.raises(svc.PipelineError) as e:
        svc._post_json("http://x", lambda: {}, token=None, timeout=5)
    assert e.value.kind == "other" and calls["n"] == 1


def test_no_answer_counts_as_busy(monkeypatch, fast_retries):
    calls = _script(monkeypatch, lambda: urllib.error.URLError("timed out"), _Resp())
    assert svc._post_json("http://x", lambda: {}, token=None, timeout=5) == {"ok": True}
    assert calls["n"] == 2


def test_fresh_idempotency_key_on_every_try(monkeypatch, fast_retries):
    keys = []
    _script(monkeypatch, lambda: _http_error(503, "ai_busy"), _Resp())
    orig = svc._post_json

    def spy(url, make_body, **kw):
        def mb():
            body = make_body()
            keys.append(body["idempotency_key"])
            return body
        return orig(url, mb, **kw)

    monkeypatch.setattr(svc, "_post_json", spy)
    svc._call_extraction(extraction_url="http://x", bucket="b", object_key="k", token=None)
    assert len(keys) == 2 and keys[0] != keys[1]


# ---------------------------------------------------------------- what the brand sees
CTX = svc.PipelineContext(brand="Zara", pins=["560008"], extraction_url="http://e", similarity_url="http://s",
                          bucket="b", bkt=None, profile={}, extract_token=None, sim_token=None)


@pytest.mark.parametrize("kind,msg", [("busy", svc.BUSY_MSG), ("unsupported", svc.UNSUPPORTED_MSG),
                                      ("other", "attribute extraction failed")])
def test_extraction_failure_text(monkeypatch, kind, msg):
    def boom(**kw):
        raise svc.PipelineError(kind)
    monkeypatch.setattr(svc, "_call_extraction", boom)
    out = svc.extract_sku(CTX, "k")
    assert out["extract_ok"] is False and out["extract_error"] == msg


@pytest.mark.parametrize("kind,msg", [("busy", svc.BUSY_MSG), ("unsupported", svc.UNSUPPORTED_MSG),
                                      ("other", "similarity comparison failed")])
def test_compare_failure_text(monkeypatch, kind, msg):
    def boom(**kw):
        raise svc.PipelineError(kind)
    monkeypatch.setattr(svc, "_call_compare_pins", boom)
    monkeypatch.setattr(bc, "attr_fit_score", lambda a, p: 0.0)
    assert svc.compare_sku(CTX, "sku", "k", {})["compare_error"] == msg


def _rows(*pairs):
    return lambda cid, limit=100: [{"extract_error": e, "compare_error": c} for e, c in pairs]


def test_job_message_when_the_ai_service_was_busy(monkeypatch):
    monkeypatch.setattr(bc, "list_campaign_skus", _rows((svc.BUSY_MSG, None), (None, "similarity comparison failed")))
    code = jobs._failure_code("c")
    assert code == "ai_busy"
    msg = jobs.svc_public_error(code)
    assert "busy" in msg.lower() and "clearer" not in msg.lower()


def test_job_message_when_every_image_was_unreadable(monkeypatch):
    monkeypatch.setattr(bc, "list_campaign_skus", _rows((None, svc.UNSUPPORTED_MSG), (None, svc.UNSUPPORTED_MSG)))
    code = jobs._failure_code("c")
    assert code == "unsupported_format" and "JPG or PNG" in jobs.svc_public_error(code)


def test_job_message_for_other_failures_is_unchanged(monkeypatch):
    monkeypatch.setattr(bc, "list_campaign_skus", _rows(("attribute extraction failed", None)))
    assert jobs._failure_code("c") == "all_failed"
    monkeypatch.setattr(bc, "list_campaign_skus", lambda *a, **k: (_ for _ in ()).throw(RuntimeError("db")))
    assert jobs._failure_code("c") == "all_failed"


# ---------------------------------------------------------------- Gemini models
def test_defaults_and_overrides(monkeypatch):
    for v in ("VERTEX_CHAT_MODEL", "GEO_GROUNDING_MODEL", "VERTEX_FALLBACK_MODEL"):
        monkeypatch.delenv(v, raising=False)
    assert vm.primary_model() == "gemini-3.5-flash"
    assert vm.primary_model("GEO_GROUNDING_MODEL") == "gemini-3.5-flash"
    assert vm.model_chain("gemini-3.5-flash") == ["gemini-3.5-flash", "gemini-3.5-flash-lite"]
    monkeypatch.setenv("VERTEX_CHAT_MODEL", "gemini-3.7-flash")
    assert vm.primary_model() == "gemini-3.7-flash"
    monkeypatch.setenv("VERTEX_FALLBACK_MODEL", "")
    assert vm.model_chain("gemini-3.5-flash") == ["gemini-3.5-flash"]


@pytest.mark.parametrize("exc,expected", [
    (gx.ResourceExhausted("429 Resource exhausted"), True),
    (gx.ServiceUnavailable("503"), True),
    (gx.DeadlineExceeded("slow"), True),
    (gx.NotFound("404 Publisher model `x` was not found"), True),
    (gx.NotFound("404 bucket missing"), False),
    (gx.InvalidArgument("bad prompt"), False),
    (gx.PermissionDenied("no"), False),
    (ValueError("bug"), False),
])
def test_which_errors_trigger_the_fallback(exc, expected):
    assert vm.is_transient(exc) is expected


def test_fallback_model_is_used_when_the_default_is_busy(monkeypatch):
    monkeypatch.delenv("VERTEX_FALLBACK_MODEL", raising=False)
    tried = []

    def fn(name):
        tried.append(name)
        if name == "gemini-3.5-flash":
            raise gx.ResourceExhausted("429")
        return "answer"

    assert vm.call_with_fallback("gemini-3.5-flash", fn) == "answer"
    assert tried == ["gemini-3.5-flash", "gemini-3.5-flash-lite"]


def test_no_fallback_for_a_real_error_or_when_both_are_busy(monkeypatch):
    monkeypatch.delenv("VERTEX_FALLBACK_MODEL", raising=False)
    tried = []

    def bad(name):
        tried.append(name)
        raise gx.InvalidArgument("bad request")

    with pytest.raises(gx.InvalidArgument):
        vm.call_with_fallback("gemini-3.5-flash", bad)
    assert tried == ["gemini-3.5-flash"]

    tried.clear()

    def busy(name):
        tried.append(name)
        raise gx.ResourceExhausted("429")

    with pytest.raises(gx.ResourceExhausted):
        vm.call_with_fallback("gemini-3.5-flash", busy)
    assert tried == ["gemini-3.5-flash", "gemini-3.5-flash-lite"]
