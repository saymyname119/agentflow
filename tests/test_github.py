import json

import httpx
import pytest

from approvalflow.github import GitHub, advisory_check_name, is_advisory_check
from approvalflow.policy import evaluate


def pr(snapshot):
    return {"head": {"sha": snapshot.head_sha}, "base": {"sha": snapshot.base_sha},
            "user": {"login": snapshot.author}, "state": "open", "draft": False,
            "mergeable": True, "changed_files": 1, "updated_at": "2026-10-28T10:00:00Z"}


def adapter(handler):
    return GitHub(client=httpx.Client(base_url="https://api.github.com", transport=httpx.MockTransport(handler)))


def test_fetch_normalizes_github_evidence(snapshot):
    def handler(request):
        if request.url.path.endswith("/files"):
            data = [snapshot.files[0].model_dump()]
        elif request.url.path.endswith("/check-runs"):
            c = snapshot.checks[0].model_dump()
            c["app"] = {"id": c.pop("app_id")}
            advisory = {**c, "name": advisory_check_name(snapshot.number),
                        "external_id": f"approvalflow:pr:{snapshot.number}"}
            data = {"check_runs": [c, advisory]}
        else:
            data = pr(snapshot)
        return httpx.Response(200, json=data)
    assert adapter(handler).snapshot(snapshot.repository, snapshot.number) == snapshot


def test_advisory_posts_neutral_summary_and_updates_the_same_commit(snapshot, policy):
    commits = f"/repos/{snapshot.repository}/commits/{snapshot.head_sha}/check-runs"
    runs = f"/repos/{snapshot.repository}/check-runs"
    app_id = 42
    recorded, writes = [], []

    def handler(request):
        if request.method == "GET":
            assert request.url.path == commits
            assert request.url.params["app_id"] == str(app_id)
            assert request.url.params["check_name"] == advisory_check_name(snapshot.number)
            other_app = {"id": 999, "name": advisory_check_name(snapshot.number),
                         "external_id": f"approvalflow:pr:{snapshot.number}",
                         "head_sha": snapshot.head_sha, "app": {"id": app_id + 1}}
            return httpx.Response(200, json={"check_runs": [other_app, *recorded]})
        data = json.loads(request.content)
        writes.append(request.method)
        assert data["name"] == advisory_check_name(snapshot.number)
        assert is_advisory_check(data)
        if request.method == "POST":
            assert request.url.path == runs
            assert data.pop("head_sha") == snapshot.head_sha
        else:
            assert request.method == "PATCH"
            assert request.url.path == runs + "/123"
            assert "head_sha" not in data
        assert data["conclusion"] == "neutral"
        assert data["external_id"] == f"approvalflow:pr:{snapshot.number}"
        check = {**data, "id": 123, "head_sha": snapshot.head_sha, "app": {"id": app_id}}
        recorded[:] = [check]
        return httpx.Response(201 if request.method == "POST" else 200, json=check)

    github = adapter(handler)
    options = {"app_id": app_id, "dashboard_url": "https://review.example"}
    assert github.publish_advisory(snapshot, evaluate(snapshot, policy), "a" * 32, **options) == 123
    assert recorded[0]["output"]["title"] == "ApprovalFlow: READY"
    snapshot.checks[0].conclusion = "failure"
    comparison = {"previous_outcome": "READY", "checks": [
        {"name": "test", "app_id": 15368, "before": ["success"], "after": ["failure"]},
    ]}
    assert github.publish_advisory(snapshot, evaluate(snapshot, policy), "b" * 32,
                                   comparison=comparison, **options) == 123
    assert recorded[0]["output"]["title"] == "ApprovalFlow: BLOCKED"
    assert "failed" in recorded[0]["output"]["summary"]
    assert "READY → BLOCKED" in recorded[0]["output"]["summary"]
    assert "`test` (app 15368): `success` → `failure`" in recorded[0]["output"]["summary"]
    assert "@@ -1" not in recorded[0]["output"]["summary"]
    assert recorded[0]["details_url"] == "https://review.example/#/workspace?review=" + "b" * 32
    snapshot.checks[0].conclusion = "success"
    assert github.publish_advisory(snapshot, evaluate(snapshot, policy), "c" * 32, **options) == 123
    assert writes == ["POST", "PATCH", "PATCH"]


def test_silent_truncation_is_not_treated_as_inspected_evidence(snapshot):
    def handler(request):
        if request.url.path.endswith("/files"):
            file = snapshot.files[0].model_dump()
            file.update(additions=10, deletions=0, patch="@@ -0,0 +1,10 @@\n+only one visible line")
            return httpx.Response(200, json=[file])
        if request.url.path.endswith("/check-runs"):
            return httpx.Response(200, json={"check_runs": []})
        return httpx.Response(200, json=pr(snapshot))
    file = adapter(handler).snapshot(snapshot.repository, snapshot.number).files[0]
    assert file.patch_complete is False
    assert "only one visible line" in file.patch


def test_visible_secret_in_incomplete_patch_still_blocks(snapshot, policy):
    from approvalflow.policy import evaluate
    def handler(request):
        if request.url.path.endswith("/files"):
            file = snapshot.files[0].model_dump()
            file.update(additions=10, deletions=0, patch="@@ -0,0 +1,10 @@\n+AKIA" + "A" * 16)
            return httpx.Response(200, json=[file])
        if request.url.path.endswith("/check-runs"):
            c = snapshot.checks[0].model_dump()
            c["app"] = {"id": c.pop("app_id")}
            return httpx.Response(200, json={"check_runs": [c]})
        return httpx.Response(200, json=pr(snapshot))
    result = evaluate(adapter(handler).snapshot(snapshot.repository, snapshot.number), policy)
    assert result.outcome == "BLOCKED"
    assert {f.code for f in result.findings} >= {"missing_patch", "secret_material"}


def test_paginated_files_do_not_stop_at_first_page():
    seen = []
    def handler(request):
        page = int(request.url.params["page"])
        seen.append(page)
        return httpx.Response(200, json=[{"filename": str(i)} for i in range(100 if page == 1 else 1)])
    assert len(adapter(handler).pages("/files")) == 101
    assert seen == [1, 2]


def test_head_changed_during_collection_is_retried(snapshot):
    reads = []
    def handler(request):
        if request.url.path.endswith("/files"):
            return httpx.Response(200, json=[snapshot.files[0].model_dump()])
        if request.url.path.endswith("/check-runs"):
            return httpx.Response(200, json={"check_runs": []})
        data = pr(snapshot)
        reads.append(1)
        if len(reads) == 2:
            data["head"]["sha"] = "c" * 40
        return httpx.Response(200, json=data)
    with pytest.raises(ValueError, match="changed while collecting"):
        adapter(handler).snapshot(snapshot.repository, snapshot.number)


@pytest.mark.parametrize("code", [403, 429, 500])
def test_api_errors_never_become_ready(code):
    with pytest.raises(httpx.HTTPStatusError):
        adapter(lambda _: httpx.Response(code, json={"message": "unavailable"})).snapshot("example/project", 7)
