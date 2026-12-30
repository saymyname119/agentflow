"""GitHub evidence adapter and publisher. Never executes PR code."""
from html import escape

import httpx

from .models import ChangedFile, Check, Snapshot
from .patches import patch_is_complete

ADVISORY_CHECK_PREFIX = "ApprovalFlow advisory"
ADVISORY_EXTERNAL_PREFIX = "approvalflow:pr:"


def is_advisory_check(check):
    external_id = check.get("external_id")
    if not isinstance(external_id, str) or not external_id.startswith(ADVISORY_EXTERNAL_PREFIX):
        return False
    number = external_id.removeprefix(ADVISORY_EXTERNAL_PREFIX)
    return number.isascii() and number.isdecimal() and check.get("name") == advisory_check_name(number)


def advisory_check_name(number):
    return f"{ADVISORY_CHECK_PREFIX} (PR #{number})"


def _inline_check_text(text):
    return "`" + " ".join(text.replace("`", "'").split())[:160] + "`"


class GitHub:
    def __init__(self, token: str = "", client: httpx.Client | None = None, *, timeout: float = 15):
        headers = {"Accept": "application/vnd.github+json", "X-GitHub-Api-Version": "2026-03-10"}
        if token:
            headers["Authorization"] = f"Bearer {token}"
        self.client = client or httpx.Client(base_url="https://api.github.com", headers=headers,
                                            timeout=timeout, follow_redirects=False)

    def get(self, path, **params):
        response = self.client.get(path, params=params)
        response.raise_for_status()
        return response.json()

    def pages(self, path, key=None, **params):
        items = []
        for page in range(1, 31):
            data = self.get(path, per_page=100, page=page, **params)
            batch = data[key] if key else data
            items.extend(batch)
            if len(batch) < 100:
                return items
        raise ValueError("GitHub pagination limit exceeded; manual review required")

    def snapshot(self, repository: str, number: int) -> Snapshot:
        path = f"/repos/{repository}/pulls/{number}"
        first = self.get(path)
        head, base = first["head"]["sha"], first["base"]["sha"]
        files = self.pages(path + "/files")
        checks = self.pages(f"/repos/{repository}/commits/{head}/check-runs", "check_runs", filter="latest")
        final = self.get(path)
        # Pull-request files are mutable. Reject torn reads, including a changed base.
        if (head, base, first["updated_at"]) != (final["head"]["sha"], final["base"]["sha"], final["updated_at"]):
            raise ValueError("Pull request changed while collecting evidence; retry")
        parsed_files = [ChangedFile.model_validate(f) for f in files]
        for file in parsed_files:
            file.patch_complete = patch_is_complete(file)
        return Snapshot(
            title=final.get("title", ""),
            repository=repository, number=number, head_sha=head, base_sha=base,
            author=final["user"]["login"], draft=final["draft"], state=final["state"],
            mergeable=final.get("mergeable"), files_complete=len(files) == final["changed_files"],
            files=parsed_files,
            checks=[Check(name=c["name"], app_id=c["app"]["id"], status=c["status"],
                          conclusion=c.get("conclusion"), head_sha=c["head_sha"])
                    for c in checks if not is_advisory_check(c)],
        )

    def publish_advisory(self, snapshot, recommendation, decision_id, *, app_id, dashboard_url, comparison=None):
        """Create or update the advisory for this PR and commit under the publisher's app."""
        repo = f"/repos/{snapshot.repository}"
        name = advisory_check_name(snapshot.number)
        external_id = f"{ADVISORY_EXTERNAL_PREFIX}{snapshot.number}"
        runs = self.get(f"{repo}/commits/{snapshot.head_sha}/check-runs", app_id=app_id,
                        check_name=name, filter="latest", per_page=100)["check_runs"]
        existing = next((run for run in runs if run.get("name") == name and run.get("external_id") == external_id
                         and run.get("head_sha") == snapshot.head_sha and (run.get("app") or {}).get("id") == app_id), None)
        summary = [
            "Advisory recommendation for human review. GitHub's required CI and review rules still apply.",
            f"Policy: {escape(recommendation.policy_version[:200])} · "
            f"{recommendation.changed_files} changed files, {recommendation.changed_lines} changed lines.",
        ]
        if comparison is not None:
            checks = comparison["checks"]
            delta = [
                "### Since the previous review",
                f"**{comparison['previous_outcome']} → {recommendation.outcome}**",
            ]
            for check in checks[:5]:
                before = _inline_check_text(", ".join(check["before"]) or "missing")
                after = _inline_check_text(", ".join(check["after"]) or "missing")
                check_label = _inline_check_text(check["name"])
                delta.append(f"- {check_label} (app {check['app_id']}): {before} → {after}")
            if len(checks) > 5:
                delta.append(f"- {len(checks) - 5} more CI changes in ApprovalFlow.")
            summary.append("\n".join(delta))
        summary.append("\n".join(f"- {escape(finding.message[:400])}" for finding in recommendation.findings[:20]))
        if len(recommendation.findings) > 20:
            summary.append("Open ApprovalFlow to see the remaining findings.")
        payload = {
            "name": name,
            "external_id": external_id,
            "conclusion": "neutral",
            "details_url": f"{dashboard_url}/#/workspace?review={decision_id}",
            "output": {"title": f"ApprovalFlow: {recommendation.outcome}", "summary": "\n\n".join(summary)},
        }
        if existing:
            response = self.client.patch(f"{repo}/check-runs/{existing['id']}", json=payload)
        else:
            response = self.client.post(f"{repo}/check-runs", json={**payload, "head_sha": snapshot.head_sha})
        response.raise_for_status()
        check = response.json()
        if (check.get("app") or {}).get("id") != app_id:
            raise ValueError("Advisory token does not belong to the configured GitHub App")
        return check["id"]

    def publish_approval(self, snapshot, decision_id, reviewer, reason):
        response = self.client.post(f"/repos/{snapshot.repository}/pulls/{snapshot.number}/reviews", json={
            "commit_id": snapshot.head_sha, "event": "APPROVE",
            "body": f"ApprovalFlow: reviewed by {reviewer}.\n\n{reason}\n\n<!-- approvalflow:{decision_id} -->",
        })
        response.raise_for_status()
        data = response.json()
        return {"review_id": data["id"], "url": data["html_url"]}
