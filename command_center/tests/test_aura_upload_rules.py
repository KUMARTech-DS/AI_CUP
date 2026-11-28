"""AURA follows the Ads Lab upload rules: JPG/PNG only, at least 3 images, and job-failure replies that
use the real job message (no contradicting 'try clearer photos')."""

import io
import json

import pytest

import aura_agent
import aura_guard as guard
import campaign_jobs
import campaign_service as svc
from test_aura_events import _event, no_model  # noqa: F401  (autouse fixture: no model call)
from test_aura_tools import JOB_ID, _ctx, _job, _png, _sess, fake_db  # noqa: F401


def _enc(fmt):
    from PIL import Image

    buf = io.BytesIO()
    Image.new("RGB", (8, 8), (200, 30, 30)).save(buf, format=fmt)
    return buf.getvalue()


# ------------------------------------------------------------------ what the paperclip accepts
def test_jpg_and_png_are_accepted_webp_is_not():
    assert guard.validate_upload(_enc("JPEG"), "image/jpeg") == "image/jpeg"
    assert guard.validate_upload(_enc("PNG"), "image/png") == "image/png"
    with pytest.raises(guard.UnsupportedImage):
        guard.validate_upload(_enc("WEBP"), "image/webp")
    with pytest.raises(guard.UnsupportedImage):
        guard.validate_upload(b"\x00\x00\x00\x18ftypheic" + b"0" * 32, "image/heic")


def test_heic_and_webp_get_the_clear_message_not_a_generic_failure(fake_db):
    sess = _sess(token="tok-rules-heic")
    for name, ctype, data in [("IMG_1.heic", "image/heic", b"\x00\x00\x00\x18ftypheic" + b"0" * 32),
                              ("a.webp", "image/webp", _enc("WEBP"))]:
        resp = aura_agent.stage_uploads(sess, [(name, ctype, data)])
        body = json.loads(resp.body)
        assert resp.status_code == 400 and body["error"]["code"] == "unsupported_image"
        assert "JPG and PNG" in body["error"]["message"] and "HEIC" in body["error"]["message"]
    assert aura_agent._staging.count("tok-rules-heic") == 0


# ------------------------------------------------------------------ the minimum
@pytest.mark.parametrize("n", [1, 2])
def test_attaching_fewer_than_three_asks_for_more_and_does_not_show_the_form(fake_db, n):
    sess = _sess(token=f"tok-rules-min{n}")
    assert aura_agent.stage_uploads(sess, [(f"{i}.png", "image/png", _png()) for i in range(n)])["staged"] == n
    resp = _event(sess, "uploads_ready")
    assert resp["input_form"] is None
    assert resp["answer"].startswith(f"{n} image(s) attached, but ranking needs at least 3")
    assert f"Attach {3 - n} more" in resp["answer"] and "JPG or PNG" in resp["answer"]


def test_with_nothing_attached_the_prompt_states_the_rules(fake_db):
    resp = _event(_sess(token="tok-rules-none"), "uploads_ready")
    assert "JPG or PNG" in resp["answer"] and "at least 3" in resp["answer"]


def test_list_uploaded_images_tells_the_model_the_minimum(fake_db):
    sess = _sess(token="tok-rules-list")
    aura_agent.stage_uploads(sess, [("a.png", "image/png", _png()), ("b.png", "image/png", _png())])
    out = aura_agent.execute_tool("list_uploaded_images", {}, _ctx(sess)).result
    assert out["count"] == 2 and out["minimum_for_ranking"] == 3 and out["ready_to_rank"] is False


def test_ranking_with_too_few_images_returns_the_server_message(fake_db):
    sess = _sess(token="tok-rules-rank")
    aura_agent.stage_uploads(sess, [("a.png", "image/png", _png())])
    form = aura_agent.execute_tool("request_inputs", {"kind": "audience", "purpose": "rank_skus"}, _ctx(sess)).form
    pin = next(f for f in form["fields"] if f["id"] == "pin_codes")["options"][0]["value"]
    resp = aura_agent.run_agent(
        aura_agent.AgentChatRequest(form_response={"form_id": form["form_id"], "values": {"pin_codes": [pin], "age_groups": "", "genders": "", "rfm_segments": ""}}),
        sess=sess, metrics_path=__import__("test_aura_tools").METRICS)
    assert "at least 3 SKU images" in resp["answer"] and resp["input_form"] is not None  # form is shown again


def test_instructions_state_the_rules():
    assert "JPG or PNG" in aura_agent.AURA_SYSTEM and "at least 3" in aura_agent.AURA_SYSTEM


# ------------------------------------------------------------------ failure replies
@pytest.mark.parametrize("code", ["ai_busy", "unsupported_format", "all_failed"])
def test_failed_job_reply_uses_the_real_message_once(fake_db, monkeypatch, code):
    msg = campaign_jobs.svc_public_error(code)
    monkeypatch.setattr(campaign_jobs, "get_job", lambda sess, jid: _job("failed", error=msg))
    answer = _event(_sess(token=f"tok-rules-fail-{code}"), "ranking_failed", JOB_ID)["answer"]
    assert msg in answer
    assert answer.lower().count("clearer product photos") == (1 if code == "all_failed" else 0)  # never twice, never for busy
    if code == "ai_busy":
        assert "attach" not in answer.lower()  # not the photos' fault: nothing to re-attach
    else:
        assert answer.endswith("Attach the images again when you're ready.")
