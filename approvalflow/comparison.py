"""Compare the stored evidence and findings from consecutive reviews."""
from collections import defaultdict


def _check_states(review):
    states = defaultdict(list)
    for check in review["evidence"]["checks"]:
        state = check["status"]
        if state == "completed" and check.get("conclusion"):
            state = check["conclusion"]
        if check["head_sha"] != review["head_sha"]:
            state += " (different commit)"
        states[check["name"], check["app_id"]].append(state)
    return {key: sorted(values) for key, values in states.items()}


def _review_context(review):
    evidence = review["evidence"]
    recommendation = review["recommendation"]
    state = evidence.get("state", "open")
    return {
        "Head commit": review["head_sha"],
        "Base commit": review["base_sha"],
        "PR status": "Draft" if state == "open" and evidence.get("draft") else state.title(),
        "Mergeability": {True: "Mergeable", False: "Conflicting", None: "Unknown"}[evidence.get("mergeable")],
        "Policy version": recommendation["policy_version"],
        "Policy engine": recommendation.get("engine_version", "Unknown"),
        "Changed files": str(recommendation["changed_files"]),
        "Changed lines": str(recommendation["changed_lines"]),
    }


def _finding_changes(before, after):
    def key(finding):
        return finding["code"], finding["severity"], finding["message"]

    earlier_paths = {key(f): set(f["paths"]) for f in before}
    changes = []
    for finding in after:
        if finding["severity"] == "info":
            continue
        paths = earlier_paths.get(key(finding))
        if paths is None:
            changes.append(finding)
        else:
            added_paths = sorted(set(finding["paths"]) - paths)
            if added_paths:
                changes.append({**finding, "paths": added_paths})
    return changes


def compare_reviews(previous, current):
    if previous is None:
        return None

    before_checks, after_checks = _check_states(previous), _check_states(current)
    checks = [
        {"name": name, "app_id": app_id, "before": before_checks.get((name, app_id), []),
         "after": after_checks.get((name, app_id), [])}
        for name, app_id in sorted(before_checks.keys() | after_checks.keys())
        if before_checks.get((name, app_id)) != after_checks.get((name, app_id))
    ]
    before_context, after_context = _review_context(previous), _review_context(current)
    context = [{"label": label, "before": value, "after": after_context[label]}
               for label, value in before_context.items() if value != after_context[label]]
    before_findings = previous["recommendation"]["findings"]
    after_findings = current["recommendation"]["findings"]
    return {
        "previous_id": previous["id"],
        "previous_outcome": previous["recommendation"]["outcome"],
        "checks": checks,
        "context": context,
        "new_findings": _finding_changes(before_findings, after_findings),
        "cleared_findings": _finding_changes(after_findings, before_findings),
    }
