import hashlib
import hmac
import json
import time
import uuid

import pytest
from fastapi.testclient import TestClient

from approvalflow.api import create_app
from approvalflow.demo import REVIEWER_TOKEN, create_demo_app
from approvalflow.policy import evaluate
from approvalflow.service import process_one
from approvalflow.storage import jobs


class Gateway:
    def __init__(self, snapshot):
        self.evidence = snapshot

    def snapshot(self, repository, number):
        return self.evidence


def bearer(token):
    return {"Authorization": f"Bearer {token}"}


@pytest.fixture
def reviewer(settings):
    return bearer(settings.reviewers["maintainer"])


@pytest.fixture
def current(store, snapshot, policy):
    return store.record(snapshot, evaluate(snapshot, policy), policy)


def test_reviewer_rechecks_current_pr_after_stale_approval(current, settings, reviewer, snapshot, store):
    github = Gateway(snapshot)
    url = f"/decisions/{current}"
    with TestClient(create_app(settings, store, github)) as client:
        snapshot.checks[0].conclusion = "failure"
        resolution = {"action": "approve", "expected_revision": 1, "reason": "Inspected file changes"}
        assert client.post(url + "/resolve", headers=reviewer, json=resolution).status_code == 409
        assert client.post(url + "/recheck").status_code == 401
        assert client.post(url + "/demo-check", headers=reviewer).status_code == 404
        job = client.post(url + "/recheck", headers=reviewer, json={"repository": "other/repo", "number": 1})
        assert job.status_code == 202
        assert client.post(url + "/recheck", headers=reviewer).status_code == 409
        assert process_one(store, github, settings.policy)
        saved = store.job(job.json()["job_id"])
        assert (saved["repository"], saved["number"]) == ("example/project", 7)
        new_url = "/decisions/" + saved["decision_id"]
        data = client.get(new_url, headers=reviewer).json()
        assert data["comparison"]["previous_id"] == current
        assert data["comparison"]["previous_outcome"] == "READY"
        assert data["recommendation"]["outcome"] == "BLOCKED"
        assert client.post(url + "/recheck", headers=reviewer).status_code == 409
        assert client.post(new_url + "/resolve", headers=reviewer, json=resolution).status_code == 409
        assert store.events(current)[-1]["actor"] == "maintainer"
        assert store.events(current)[-1]["action"] == "recheck_requested"
        settings.repositories.clear()
        assert client.post(new_url + "/recheck", headers=reviewer).status_code == 403


@pytest.mark.parametrize("action", ["approve", "reject"])
def test_identical_evidence_preserves_resolution_and_changed_ci_reopens_it(current, action, store, snapshot, policy):
    assert store.resolve(current, 1, "maintainer", action, "I inspected the change.")
    assert store.enqueue("duplicate-ci", snapshot.repository, snapshot.number)
    assert process_one(store, Gateway(snapshot), policy)
    assert store.job("duplicate-ci")["decision_id"] == current
    assert store.decision(current)["resolution"] == action
    assert store.events(current)[-1]["action"] == "evidence_confirmed"
    snapshot.checks[0].conclusion = "failure"
    assert store.enqueue("changed-ci", snapshot.repository, snapshot.number)
    assert process_one(store, Gateway(snapshot), policy)
    assert not store.is_current(current)
    latest = store.decision(store.job("changed-ci")["decision_id"])
    assert latest["resolution"] is None
    assert latest["recommendation"]["outcome"] == "BLOCKED"


def test_late_worker_cannot_replace_a_newer_result(store, snapshot, policy):
    class SlowGateway:
        def snapshot(self, repository, number):
            newer = snapshot.model_copy(deep=True)
            newer.checks[0].conclusion = "failure"
            store.enqueue("new", repository, number)
            assert process_one(store, Gateway(newer), policy)
            return snapshot

    store.enqueue("old", snapshot.repository, snapshot.number)
    assert process_one(store, SlowGateway(), policy)
    assert store.job("old")["status"] == "retry"
    assert len(store.recent()) == 1
    assert store.recent()[0]["recommendation"]["outcome"] == "BLOCKED"


@pytest.mark.parametrize("action", ["approve", "reject"])
def test_late_worker_cannot_undo_same_pointer_confirmation(current, action, store, snapshot, policy):
    assert store.resolve(current, 1, "maintainer", action, "Reviewed the evidence.")
    stale = snapshot.model_copy(deep=True)
    stale.checks[0].conclusion = "failure"

    class SlowGateway:
        def snapshot(self, repository, number):
            # The check recovers while the older worker is still evaluating the failure.
            store.enqueue("recovered", repository, number)
            assert process_one(store, Gateway(snapshot), policy)
            return stale

    store.enqueue("old", snapshot.repository, snapshot.number)
    assert process_one(store, SlowGateway(), policy)
    assert store.job("recovered")["decision_id"] == current
    assert store.job("old")["status"] == "retry"
    assert store.is_current(current)
    assert len(store.recent()) == 1
    with store.engine.begin() as db:
        db.execute(jobs.update().where(jobs.c.id == "old").values(available_at=0))
    assert process_one(store, Gateway(snapshot), policy)
    assert store.job("old")["decision_id"] == current
    assert store.decision(current)["resolution"] == action


@pytest.mark.parametrize("action,changes", [
    ("converted_to_draft", {}), ("closed", {}), ("edited", {"base": {}}), ("edited", {"title": {}}),
])
def test_pr_state_webhooks_queue_fresh_evidence(action, changes, settings, store):
    payload = {"repository": {"full_name": "example/project"}, "number": 7, "action": action, "changes": changes}
    body = json.dumps(payload).encode()
    signature = hmac.new(settings.webhook_secret.encode(), body, hashlib.sha256).hexdigest()
    headers = {"X-GitHub-Event": "pull_request", "X-GitHub-Delivery": uuid.uuid4().hex,
               "X-Hub-Signature-256": "sha256=" + signature}
    with TestClient(create_app(settings, store, object())) as client:
        assert client.post("/webhooks/github", content=body, headers=headers).json()["status"] == "queued"


def test_demo_can_fail_and_restore_actual_required_checks(tmp_path):
    headers = bearer(REVIEWER_TOKEN)
    with TestClient(create_demo_app("sqlite:///" + (tmp_path / "demo.db").as_posix())) as client:
        rows = client.get("/decisions", headers=headers).json()
        row = next(r for r in rows if r["recommendation"]["outcome"] == "READY" and not r["resolution"])
        check = row["evidence"]["required_checks"][0]
        head = row["head_sha"]
        url = f"/decisions/{row['id']}/demo-check"
        assert client.post(url, headers=headers, json={**check, "app_id": 7, "conclusion": "failure"}).status_code == 422
        for conclusion, outcome in [("failure", "BLOCKED"), ("success", "READY")]:
            response = client.post(f"/decisions/{row['id']}/demo-check", headers=headers,
                                   json={**check, "conclusion": conclusion})
            assert response.status_code == 202
            job_id = response.json()["job_id"]
            deadline = time.monotonic() + 5
            while time.monotonic() < deadline:
                job = client.get(f"/jobs/{job_id}", headers=headers).json()
                if job["status"] == "done":
                    break
                time.sleep(.05)
            assert job["status"] == "done"
            row = client.get("/decisions/" + job["decision_id"], headers=headers).json()
            assert row["head_sha"] == head
            assert row["recommendation"]["outcome"] == outcome
            assert row["comparison"]["checks"][0]["after"] == [conclusion]


def test_previews_are_opt_in_commit_bound_and_not_stored(current, settings, reviewer, snapshot, store):
    url = f"/decisions/{current}/patches"
    with TestClient(create_app(settings, store, Gateway(snapshot))) as client:
        assert client.get(url).status_code == 401
        assert client.get(url, headers=reviewer).status_code == 403
        settings.patch_preview_enabled = True
        assert client.get(url, headers=bearer(settings.operator_token)).status_code == 403
        response = client.get(url, headers=reviewer)
        assert "no-store" in response.headers["cache-control"]
        assert response.json()["files"] == [{"filename": "README.md", "patch": snapshot.files[0].patch,
                                              "complete": True, "withheld": False}]
        assert "patch" not in store.decision(current)["evidence"]["files"][0]
        snapshot.files[0].patch = "+replacement"
        stale = client.get(url, headers=reviewer)
        assert stale.status_code == 409
        assert "replacement" not in stale.text
        settings.repositories.clear()
        assert client.get(url, headers=reviewer).status_code == 403


@pytest.mark.parametrize("name,patch", [
    ("notes.md", "-ghp_" + "x" * 36), ("notes.md", "+-----BEGIN PRIVATE KEY-----"),
    ("docs/.env.local", "+SENSITIVE=xyz"), ("id.key", "+sensitive")
])
def test_previews_withhold_recognized_secrets(name, patch, settings, reviewer, store, snapshot, policy):
    settings.patch_preview_enabled = True
    snapshot.files[0].patch = patch
    snapshot.files[0].filename = name
    key = store.record(snapshot, evaluate(snapshot, policy), policy)
    with TestClient(create_app(settings, store, Gateway(snapshot))) as client:
        response = client.get(f"/decisions/{key}/patches", headers=reviewer)
        assert response.json()["files"][0]["withheld"]
        assert response.json()["files"][0]["patch"] is None
        assert patch not in response.text
