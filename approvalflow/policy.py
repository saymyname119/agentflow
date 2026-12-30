"""Pure decision function. Repository text never changes the trusted policy."""
import fnmatch
import re
from collections import Counter
from pathlib import PurePosixPath

from .models import Finding, Policy, Recommendation, RequiredCheck, Snapshot
from .patches import added_lines

SOURCE_SUFFIXES = {".py", ".js", ".jsx", ".ts", ".tsx", ".go", ".java", ".rs", ".cpp", ".c"}
TEST_DIRS = {"test", "tests", "__tests__"}
SECRET = re.compile(r"(?:AKIA[0-9A-Z]{16}|-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|gh[pousr]_[A-Za-z0-9]{30,})")
RISKY_OPERATION = re.compile(r"\b(?:eval|exec|pickle\.loads)\s*\(|shell\s*=\s*True|\b(?:DROP\s+TABLE|TRUNCATE\s+TABLE)\b", re.IGNORECASE)


def matches(path: str, pattern: str) -> bool:
    return fnmatch.fnmatchcase(path.lower(), pattern.lower()) or (
        pattern.startswith("**/") and fnmatch.fnmatchcase(path.lower(), pattern[3:].lower())
    )


def is_test(path: str) -> bool:
    p = PurePosixPath(path.lower())
    return any(x in TEST_DIRS for x in p.parts) or bool(
        re.search(r"(^test_|_test\.|\.test\.|\.spec\.)", p.name)
    )


def module_key(path: str) -> tuple[tuple[str, ...], str, str]:
    # Match mirrored source/test trees and colocated tests, retaining the package and language.
    file = PurePosixPath(path)
    package = tuple(p for p in file.parent.parts if p.lower() not in TEST_DIRS and p != "src")
    stem = re.sub(r"(^test_|_test$|\.test$|\.spec$)", "", file.stem, flags=re.IGNORECASE)
    return package, stem, file.suffix.lower()


def required_check_issue(snapshot: Snapshot, required: RequiredCheck) -> str | None:
    named = [c for c in snapshot.checks if c.name == required.name]
    if not named:
        return "is missing. Run the required workflow on this commit."
    trusted = [c for c in named if c.app_id == required.app_id]
    if not trusted:
        producers = ", ".join(str(app) for app in sorted({c.app_id for c in named}))
        return f"has no trusted run. Other apps reported it (IDs {producers}). Run it with the configured app."
    current = [c for c in trusted if c.head_sha == snapshot.head_sha]
    if not current:
        return "only ran on a different commit. Rerun it on this PR's latest commit."
    if len(current) != 1:
        return f"is ambiguous ({len(current)} matching runs). Use unique check names and rerun CI."
    check = current[0]
    if check.status != "completed":
        return f"is {check.status.replace('_', ' ')}. Wait for completion and recheck."
    if check.conclusion == "success":
        return None
    if check.conclusion == "failure":
        return "failed. Inspect the CI logs, fix the failure and rerun the check."
    if check.conclusion == "action_required":
        return "reports an action required in GitHub. Open the check and follow its instructions."
    if check.conclusion == "skipped":
        return "was skipped. Check the workflow filters and rerun it on this commit."
    if not check.conclusion:
        return "has no conclusion. Inspect the CI logs and rerun the check."
    return f"reported {check.conclusion.replace('_', ' ')!r}. Inspect the CI logs and rerun the check."


def evaluate(snapshot: Snapshot, policy: Policy) -> Recommendation:
    findings: list[Finding] = []

    def add(code, message, severity, paths=None):
        findings.append(Finding(code=code, message=message, severity=severity, paths=paths or []))

    if snapshot.state != "open":
        add("not_ready", "This pull request is closed. Only open pull requests can receive sign-off.", "block")
    elif snapshot.draft:
        add("not_ready", "This is a draft. Mark it ready for review on GitHub, then recheck.", "block")
    if snapshot.mergeable is False:
        add("mergeability", "GitHub reports a merge conflict. Resolve it against the base branch, then recheck.", "block")
    elif snapshot.mergeable is None and snapshot.state == "open":
        add("mergeability", "GitHub has not confirmed mergeability yet. Wait for it to finish and recheck.", "block")
    if not snapshot.files_complete or not snapshot.files:
        add("incomplete_files", "Changed-file evidence is incomplete or empty.", "block")

    for required in policy.required_checks:
        issue = required_check_issue(snapshot, required)
        if issue:
            add("required_ci", f"Required check {required.name!r} from app {required.app_id} {issue}", "block")

    lines = sum(f.additions + f.deletions for f in snapshot.files)
    if lines > policy.max_lines or len(snapshot.files) > policy.max_files:
        limits = []
        if lines > policy.max_lines:
            limits.append(f"{lines} changed lines (limit {policy.max_lines})")
        if len(snapshot.files) > policy.max_files:
            limits.append(f"{len(snapshot.files)} files (limit {policy.max_files})")
        add("large_change", "Review the scope of this change across " + " and ".join(limits) + ".", "review")
    sensitive, deleted_tests, missing_patch, secrets, risky_operations, renamed_source = [], [], [], [], [], []
    source_files, test_keys, renamed_tests = [], set(), []
    for file in snapshot.files:
        paths = [file.filename] + ([file.previous_filename] if file.previous_filename else [])
        if any(matches(path, pattern) for path in paths for pattern in policy.sensitive_patterns):
            sensitive.append(file.filename)
        if (file.previous_filename and not is_test(file.previous_filename)
                and PurePosixPath(file.previous_filename).suffix.lower() in SOURCE_SUFFIXES):
            renamed_source.append(file.filename)
        if is_test(file.filename):
            if file.status == "removed" or (file.deletions > 0 and file.additions == 0):
                deleted_tests.append(file.filename)
            elif file.status == "renamed" or file.previous_filename:
                renamed_tests.append(file.filename)
            elif file.additions > 0:
                test_keys.add(module_key(file.filename))
        elif file.previous_filename and is_test(file.previous_filename):
            deleted_tests.append(file.filename)
        elif PurePosixPath(file.filename).suffix.lower() in SOURCE_SUFFIXES:
            source_files.append(file.filename)
        # Binary files, omitted or truncated patches cannot be treated as inspected.
        if file.patch is None or not file.patch_complete or "... diff too large ..." in (file.patch or ""):
            missing_patch.append(file.filename)
        added = "\n".join(added_lines(file.patch))
        if SECRET.search(added):
            secrets.append(file.filename)
        if not is_test(file.filename) and RISKY_OPERATION.search(added):
            risky_operations.append(file.filename)
    if sensitive:
        add("sensitive_paths", "These files match protected path rules. Inspect the changes and their tests before sign-off.", "review", sensitive)
    if deleted_tests:
        add("test_removal", "Tests were removed or only deleted from.", "review", deleted_tests)
    if renamed_tests:
        add("test_rename", "Tests moved or changed names. Verify that CI still discovers and runs them.", "review", renamed_tests)
    if missing_patch:
        add("missing_patch", "Some file contents could not be inspected.", "review", missing_patch)
    if secrets:
        add("secret_material", "Added lines resemble credentials; inspect and rotate any real secret.", "block", secrets)
    if risky_operations:
        add("risky_operation", "Added lines contain dynamic execution or destructive data operations; inspect their intent.", "review", risky_operations)
    if renamed_source:
        add("source_rename", "Renamed source files require review of their original and new roles.", "review", renamed_source)
    modules = {path: module_key(path) for path in source_files}
    counts = Counter(modules.values())
    uncovered = [path for path, key in modules.items() if counts[key] > 1 or key not in test_keys]
    if uncovered:
        add("test_gap", "No test update clearly matched the module path and file extension. "
            "Check how these files are tested.", "review", uncovered)
    if not findings:
        add("low_risk", "Small change, required checks passed, and no configured risk signal was found.", "info")
    outcome = "BLOCKED" if any(f.severity == "block" for f in findings) else (
        "REVIEW" if any(f.severity == "review" for f in findings) else "READY")
    return Recommendation(outcome=outcome, policy_version=policy.version, findings=findings,
                          changed_lines=lines, changed_files=len(snapshot.files))
