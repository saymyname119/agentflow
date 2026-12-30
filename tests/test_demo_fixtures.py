from concurrent.futures import ThreadPoolExecutor

import pytest

from approvalflow.demo import DemoGitHub, fixtures
from approvalflow.patches import patch_is_complete
from approvalflow.policy import evaluate


def test_demo_uses_inspectable_changes_and_commit_bound_checks(policy):
    samples = fixtures()
    assert samples == fixtures()
    assert len({sample.head_sha for sample in samples}) == len(samples)
    for sample in samples:
        assert all(check.head_sha == sample.head_sha for check in sample.checks)
        for file in sample.files:
            assert file.patch.startswith("@@ ")
            assert file.additions + file.deletions > 0
            assert file.patch_complete and patch_is_complete(file)
    assert {s.number: evaluate(s, policy).outcome for s in samples} == {
        142: "REVIEW", 143: "READY", 144: "REVIEW", 145: "BLOCKED",
        146: "REVIEW", 147: "READY", 148: "REVIEW", 149: "READY",
    }


def test_demo_check_change_keeps_source_and_other_reviews_unchanged(policy):
    samples = fixtures()
    github = DemoGitHub(samples)
    other, ready = samples[:2]
    ref = (ready.repository, ready.number)
    before = github.snapshot(*ref)
    assert github.set_check(*ref, "test", 15368, "failure") == "success"
    blocked = github.snapshot(*ref)
    assert evaluate(before, policy).outcome == "READY"
    assert evaluate(blocked, policy).outcome == "BLOCKED"
    assert before == ready
    assert before.head_sha == blocked.head_sha
    assert before.files == blocked.files
    assert before.checks[1:] == blocked.checks[1:]
    assert github.snapshot(other.repository, other.number) == other
    assert github.set_check(*ref, "test", 15368, "success") == "failure"
    assert github.snapshot(*ref) == before
    assert evaluate(blocked, policy).outcome == "BLOCKED"


def test_concurrent_demo_check_changes_report_one_initial_transition():
    sample = fixtures()[1]
    github = DemoGitHub([sample])
    with ThreadPoolExecutor(max_workers=8) as pool:
        results = list(pool.map(lambda _: github.set_check(
            sample.repository, sample.number, "lint", 15368, "failure"), range(16)))
    assert results.count("success") == 1
    assert results.count("failure") == 15


@pytest.mark.parametrize("attribute, value", [
    ("repository", "unknown/repository"), ("number", 99), ("name", "unknown"),
    ("app_id", 3), ("conclusion", "skipped"),
])
def test_demo_rejects_invalid_check_updates(attribute, value):
    sample = fixtures()[0]
    github = DemoGitHub([sample])
    request = dict(repository=sample.repository, number=sample.number, name="test",
                   app_id=15368, conclusion="failure")
    request[attribute] = value
    with pytest.raises(ValueError):
        github.set_check(**request)
    assert github.snapshot(sample.repository, sample.number) == sample
