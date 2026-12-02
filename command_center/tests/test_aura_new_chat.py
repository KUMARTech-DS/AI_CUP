"""AURA "New chat": clears this session's conversation, open forms, active campaign/job, attached images and
pending confirmations on the server, without touching other sessions."""

import json

import pytest
from fastapi.testclient import TestClient

import auth_acl
import aura_agent
import main
from test_aura_tools import _png, _sess, fake_db  # noqa: F401


def _populate(token):
    st = aura_agent._state_for(token)
    st.history.append(("user", "hello"))
    st.forms["f1"] = {"kind": "audience", "at": 0}
    st.active_campaign_id, st.active_job_id = "c-1", "j-1"
    st.ranked = [{"sku_uuid": "x"}]
    aura_agent._staging.put(token, [aura_agent.guard.StagedImage("a.png", "image/png", _png())])
    return aura_agent._confirms.issue(token, "launch_campaign", {"campaign": "c-1"})


def _fresh(token):
    st = aura_agent._state_for(token)
    return (not st.history and not st.forms and st.active_campaign_id is None and st.active_job_id is None
            and not st.ranked and aura_agent._staging.count(token) == 0)


def test_new_chat_clears_everything_for_that_session(fake_db):
    sess = _sess(token="tok-newchat-1")
    confirm = _populate("tok-newchat-1")
    assert not _fresh("tok-newchat-1")
    out = aura_agent.reset_session(sess)
    assert out["ok"] is True and out["request_id"]
    assert _fresh("tok-newchat-1")
    assert aura_agent._confirms.consume("tok-newchat-1", confirm) is None  # a pending action cannot be confirmed any more


def test_other_sessions_are_untouched(fake_db):
    _populate("tok-newchat-a")
    other_confirm = _populate("tok-newchat-b")
    aura_agent.reset_session(_sess(token="tok-newchat-a"))
    assert _fresh("tok-newchat-a")
    assert aura_agent._state_for("tok-newchat-b").history == [("user", "hello")]
    assert aura_agent._staging.count("tok-newchat-b") == 1
    assert aura_agent._confirms.consume("tok-newchat-b", other_confirm) is not None


def test_new_chat_on_an_empty_chat_is_harmless(fake_db):
    assert aura_agent.reset_session(_sess(token="tok-newchat-empty"))["ok"] is True


def test_new_chat_needs_a_session_and_an_allowed_role(fake_db):
    assert aura_agent.reset_session(None).status_code == 401
    cust = {"role": "customer", "token": "tok-cust", "username": "c"}
    assert aura_agent.reset_session(cust).status_code == 403
    assert json.loads(aura_agent.reset_session(None).body)["error"]["code"] == "auth"


def test_confirmation_store_clear_session_counts_only_that_session():
    store = aura_agent.guard.ConfirmationStore()
    t1 = store.issue("s1", "launch", {"a": 1}); store.issue("s1", "launch", {"a": 2}); t3 = store.issue("s2", "launch", {"a": 3})
    assert store.clear_session("s1") == 2
    assert store.consume("s1", t1) is None and store.consume("s2", t3) is not None
    assert store.clear_session("nobody") == 0


@pytest.fixture
def client(monkeypatch):
    sessions = {"adm": {"role": "admin", "username": "ops-admin", "token": "adm"}}
    monkeypatch.setattr(auth_acl, "get_session", lambda tok: sessions.get(tok))
    return TestClient(main.app, raise_server_exceptions=False)


def test_reset_route(client, fake_db):
    assert client.post("/v1/agent/reset").status_code == 401
    assert client.post("/v1/agent/reset", headers={"X-Session-Token": "nope"}).status_code == 401
    _populate("adm")
    r = client.post("/v1/agent/reset", headers={"X-Session-Token": "adm"})
    assert r.status_code == 200 and r.json()["ok"] is True
    assert _fresh("adm")
