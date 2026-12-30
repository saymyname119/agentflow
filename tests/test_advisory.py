import pytest
from fastapi.testclient import TestClient

from approvalflow import cli
from approvalflow.api import create_app
from approvalflow.config import Settings
from approvalflow.policy import evaluate
from approvalflow.service import process_one


class EvidenceGateway:
    def __init__(self, snapshot):
        self.evidence = snapshot

    def snapshot(self, repository, number):
        return self.evidence


def test_worker_keeps_its_review_when_advisory_fails(store, policy, snapshot, caplog):
    store.enqueue("job", snapshot.repository, snapshot.number)

    def reject_check(evidence, recommendation, decision_id, *, comparison):
        assert evidence == snapshot
        assert recommendation.outcome == "READY"
        assert store.job("job")["decision_id"] == decision_id
        assert comparison is None
        raise RuntimeError("unexpected output transport error")

    assert process_one(store, EvidenceGateway(snapshot), policy, reject_check)
    assert store.job("job")["status"] == "done"
    assert store.claim() is None
    assert "advisory_failed" in caplog.text and "error=RuntimeError" in caplog.text


def test_superseded_worker_does_not_replace_newer_advisory(store, policy, snapshot, monkeypatch):
    store.enqueue("job", snapshot.repository, snapshot.number)
    complete = store.complete

    def complete_then_supersede(job, evidence, recommendation, rules):
        original_id = complete(job, evidence, recommendation, rules)
        store.record(evidence, recommendation, rules)
        return original_id

    monkeypatch.setattr(store, "complete", complete_then_supersede)
    writes = []
    assert process_one(store, EvidenceGateway(snapshot), policy, lambda *args, **kwargs: writes.append(args))
    assert not writes


def test_advisory_link_includes_older_review_only_for_allowed_repos(settings, store, snapshot, policy, monkeypatch):
    older = store.record(snapshot, evaluate(snapshot, policy), policy)
    outside = snapshot.model_copy(update={"repository": "another/private"})
    forbidden = store.record(outside, evaluate(outside, policy), policy)
    monkeypatch.setattr(store, "recent", lambda _: [])
    headers = {"Authorization": "Bearer " + settings.reviewers["maintainer"]}

    with TestClient(create_app(settings, store, object())) as client:
        assert client.get("/decisions", params={"include": older}).status_code == 401
        response = client.get("/decisions", params={"include": older}, headers=headers)
        assert [row["id"] for row in response.json()] == [older]
        response = client.get("/decisions", params={"include": forbidden}, headers=headers)
        assert response.json() == []


def test_worker_cli_uses_separate_advisory_credentials(monkeypatch, settings, store, snapshot):
    from approvalflow import github, storage

    settings.github_token = "read-only"
    settings.github_advisory_app_id = 42
    settings.github_advisory_token = "check-writer"
    settings.dashboard_url = "https://review.example"
    previous = store.record(snapshot, evaluate(snapshot, settings.policy), settings.policy)
    snapshot.checks[0].conclusion = "failure"
    store.enqueue("job", snapshot.repository, snapshot.number)
    tokens, writes = [], []

    class Client(EvidenceGateway):
        def __init__(self, token, **kwargs):
            super().__init__(snapshot)
            self.token = token
            self.client = self
            tokens.append(token)

        def snapshot(self, repository, number):
            assert self.token == "read-only"
            return super().snapshot(repository, number)

        def publish_advisory(self, evidence, recommendation, decision_id, *, app_id, dashboard_url, comparison):
            assert self.token == "check-writer"
            assert store.job("job")["decision_id"] == decision_id
            assert comparison["previous_id"] == previous
            assert comparison["previous_outcome"] == "READY"
            assert comparison["checks"][0]["after"] == ["failure"]
            writes.append((evidence.head_sha, recommendation.outcome, app_id, dashboard_url))
            return 123

        def close(self):
            pass

    monkeypatch.setattr("sys.argv", ["approvalflow", "worker", "--once"])
    monkeypatch.setattr(Settings, "load", lambda: settings)
    monkeypatch.setattr(github, "GitHub", Client)
    monkeypatch.setattr(storage, "Store", lambda _: store)
    cli.main()
    assert tokens == ["read-only", "check-writer"]
    assert writes == [(snapshot.head_sha, "BLOCKED", 42, "https://review.example")]


def test_advisory_config_uses_an_app_distinct_from_ci(monkeypatch, settings, policy, tmp_path):
    policy_path = tmp_path / "policy.json"
    policy_path.write_text(policy.model_dump_json())
    for name, value in {
        "WEBHOOK_SECRET": settings.webhook_secret,
        "OPERATOR_TOKEN": settings.operator_token,
        "REVIEWER_TOKENS": '{"maintainer": "' + settings.reviewers["maintainer"] + '"}',
        "ALLOWED_REPOSITORIES": "example/project",
        "POLICY_FILE": str(policy_path),
        "GITHUB_ADVISORY_APP_ID": "42",
        "APPROVALFLOW_DASHBOARD_URL": "https://review.example/",
        "LLM_AUDIT_ENABLED": "false",
    }.items():
        monkeypatch.setenv(name, value)
    monkeypatch.delenv("GITHUB_ADVISORY_TOKEN", raising=False)
    with pytest.raises(ValueError, match="require GITHUB_ADVISORY_APP_ID and GITHUB_ADVISORY_TOKEN"):
        Settings.load()

    monkeypatch.setenv("GITHUB_ADVISORY_TOKEN", "installation-credential")
    assert Settings.load().dashboard_url == "https://review.example"

    monkeypatch.setenv("GITHUB_ADVISORY_APP_ID", str(policy.required_checks[0].app_id))
    with pytest.raises(ValueError, match="separate from required CI"):
        Settings.load()
