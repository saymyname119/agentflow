from fastapi.testclient import TestClient

from approvalflow.api import create_app
from approvalflow.comparison import compare_reviews
from approvalflow.policy import evaluate
from approvalflow.storage import decisions, review_predecessors


def test_ci_regression_compares_with_prior_review_of_same_pr(settings, store, snapshot, policy):
    ready = store.record(snapshot, evaluate(snapshot, policy), policy)
    other = snapshot.model_copy(update={"number": snapshot.number + 1})
    store.record(other, evaluate(other, policy), policy)

    failing = snapshot.model_copy(deep=True)
    failing.head_sha = "c" * 40
    failing.checks[0].head_sha = failing.head_sha
    failing.checks[0].conclusion = "failure"
    blocked = store.record(failing, evaluate(failing, policy), policy)
    recovered = store.record(snapshot, evaluate(snapshot, policy), policy)
    # Storage order follows the serialized PR history, even when the clock moves backwards.
    with store.engine.begin() as db:
        db.execute(decisions.update().where(decisions.c.id == blocked).values(created_at=0))

    headers = {"Authorization": "Bearer " + settings.reviewers["maintainer"]}
    with TestClient(create_app(settings, store, object())) as client:
        assert client.get(f"/decisions/{ready}", headers=headers).json()["comparison"] is None
        middle = client.get(f"/decisions/{blocked}", headers=headers).json()
        assert middle["is_current"] is False
        comparison = middle["comparison"]
        assert comparison["previous_id"] == ready
        assert comparison["previous_outcome"] == "READY"
        assert middle["recommendation"]["outcome"] == "BLOCKED"
        assert comparison["context"] == [
            {"label": "Head commit", "before": snapshot.head_sha, "after": failing.head_sha},
        ]
        assert comparison["checks"] == [
            {"name": "test", "app_id": 15368, "before": ["success"], "after": ["failure"]},
        ]
        assert [finding["code"] for finding in comparison["new_findings"]] == ["required_ci"]

        latest = client.get(f"/decisions/{recovered}", headers=headers).json()
        assert latest["comparison"]["previous_id"] == blocked
        assert latest["comparison"]["previous_outcome"] == "BLOCKED"
        assert [finding["code"] for finding in latest["comparison"]["cleared_findings"]] == ["required_ci"]


def test_comparison_uses_saved_chronology_for_legacy_reviews(store, snapshot, policy):
    first = store.record(snapshot, evaluate(snapshot, policy), policy)
    second = store.record(snapshot, evaluate(snapshot, policy), policy)
    with store.engine.begin() as db:
        db.execute(review_predecessors.delete().where(review_predecessors.c.decision_id.in_([first, second])))
        db.execute(decisions.update().where(decisions.c.id == first).values(created_at=10))
        db.execute(decisions.update().where(decisions.c.id == second).values(created_at=20))

    current = store.decision(second)
    comparison = compare_reviews(store.previous_decision(current), current)
    assert comparison == {"previous_id": first, "previous_outcome": "READY", "checks": [], "context": [],
                          "new_findings": [], "cleared_findings": []}


def test_same_finding_shows_only_changed_paths(store, snapshot, policy):
    before = snapshot.model_copy(deep=True)
    before.files[0].filename = "payments/old.py"
    after = snapshot.model_copy(deep=True)
    after.files[0].filename = "payments/new.py"
    previous = store.record(before, evaluate(before, policy), policy)
    current = store.record(after, evaluate(after, policy), policy)
    comparison = compare_reviews(store.decision(previous), store.decision(current))
    introduced = next(finding for finding in comparison["new_findings"] if finding["code"] == "sensitive_paths")
    cleared = next(finding for finding in comparison["cleared_findings"] if finding["code"] == "sensitive_paths")
    assert introduced["paths"] == ["payments/new.py"]
    assert cleared["paths"] == ["payments/old.py"]
