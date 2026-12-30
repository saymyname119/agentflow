import hashlib
import hmac
import json
import uuid

import pytest
from fastapi.testclient import TestClient

from approvalflow.api import create_app
from approvalflow.github import advisory_check_name


def send_completion(client, settings, event, check, delivery_id=None):
    body = json.dumps({"action": "completed", "repository": {"full_name": "example/project"},
                       event: check}).encode()
    headers = {"X-Hub-Signature-256": "sha256=" + hmac.new(settings.webhook_secret.encode(), body, hashlib.sha256).hexdigest(),
               "X-GitHub-Delivery": delivery_id or uuid.uuid4().hex, "X-GitHub-Event": event}
    return client.post("/webhooks/github", content=body, headers=headers)


@pytest.mark.parametrize("event", ["check_run", "check_suite"])
def test_ci_completion_queues_each_associated_pr(settings, store, event):
    check = {"pull_requests": [{"number": 7}, {"number": 8}]}
    delivery = uuid.uuid4().hex
    with TestClient(create_app(settings, store, object())) as client:
        first = send_completion(client, settings, event, check, delivery)
        assert first.status_code == 202
        queued = first.json()["jobs"]
        assert len(queued) == 2
        assert all(x["status"] == "queued" for x in queued)
        second = send_completion(client, settings, event, check, delivery).json()["jobs"]
        assert all(x["status"] == "duplicate" for x in second)


def test_advisory_completion_cannot_queue_another_review(settings, store):
    settings.github_advisory_app_id = 42
    pull_requests = [{"number": 7}]
    with TestClient(create_app(settings, store, object())) as client:
        advisory = send_completion(client, settings, "check_run", {
            "name": advisory_check_name(7), "external_id": "approvalflow:pr:7",
            "app": {"id": 42}, "pull_requests": pull_requests,
        })
        suite = send_completion(client, settings, "check_suite", {
            "app": {"id": 42}, "pull_requests": pull_requests,
        })
        assert advisory.json() == suite.json() == {"status": "ignored"}
        assert store.claim() is None
        ci = send_completion(client, settings, "check_suite", {
            "app": {"id": settings.policy.required_checks[0].app_id}, "pull_requests": pull_requests,
        })
        assert ci.json()["jobs"][0]["status"] == "queued"
