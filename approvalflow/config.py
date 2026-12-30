import json
import os
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import urlsplit

from .models import Policy


@dataclass
class Settings:
    database_url: str
    webhook_secret: str
    operator_token: str
    reviewers: dict[str, str]  # GitHub login -> secret bearer token
    repositories: set[str]
    policy: Policy
    github_token: str = ""
    github_write_enabled: bool = False
    demo_mode: bool = False
    llm_audit_enabled: bool = False
    openai_api_key: str = ""
    llm_model: str = ""
    github_advisory_app_id: int | None = None
    github_advisory_token: str = ""
    dashboard_url: str = ""
    patch_preview_enabled: bool = False

    @classmethod
    def load(cls):
        advisory_app_id = os.getenv("GITHUB_ADVISORY_APP_ID", "").strip()
        settings = cls(
            database_url=os.getenv("DATABASE_URL", "sqlite:///approvalflow.db"),
            webhook_secret=os.environ["WEBHOOK_SECRET"],
            operator_token=os.environ["OPERATOR_TOKEN"],
            reviewers=json.loads(os.environ["REVIEWER_TOKENS"]),
            repositories={r.strip().lower() for r in os.environ["ALLOWED_REPOSITORIES"].split(",") if r.strip()},
            policy=Policy.model_validate_json(Path(os.getenv("POLICY_FILE", "policy.json")).read_text()),
            github_token=os.getenv("GITHUB_TOKEN", ""),
            github_write_enabled=os.getenv("GITHUB_WRITE_ENABLED", "false").lower() == "true",
            patch_preview_enabled=os.getenv("PATCH_PREVIEW_ENABLED", "false").lower() == "true",
            llm_audit_enabled=os.getenv("LLM_AUDIT_ENABLED", "false").lower() == "true",
            openai_api_key=os.getenv("OPENAI_API_KEY", ""),
            llm_model=os.getenv("LLM_MODEL", ""),
            github_advisory_app_id=int(advisory_app_id) if advisory_app_id else None,
            github_advisory_token=os.getenv("GITHUB_ADVISORY_TOKEN", "").strip(),
            dashboard_url=os.getenv("APPROVALFLOW_DASHBOARD_URL", "").strip().rstrip("/"),
        )
        secrets = [settings.webhook_secret, settings.operator_token, *settings.reviewers.values()]
        if settings.llm_audit_enabled and (not settings.openai_api_key or not settings.llm_model):
            raise ValueError("Enabled LLM audit requires OPENAI_API_KEY and LLM_MODEL")
        if not settings.repositories or not settings.reviewers or any(len(s) < 32 for s in secrets):
            raise ValueError("Configure allowed repositories, reviewers and separate secrets of at least 32 characters")
        if len(secrets) != len(set(secrets)):
            raise ValueError("Webhook, operator and reviewer secrets must be different")
        if any(not name.strip() or name.lower() == "operator" for name in settings.reviewers):
            raise ValueError("Reviewer names must be nonempty GitHub logins; operator is reserved")
        if settings.github_advisory_app_id is not None or settings.github_advisory_token:
            if (settings.github_advisory_app_id is None or settings.github_advisory_app_id <= 0
                    or not settings.github_advisory_token):
                raise ValueError("Advisory checks require GITHUB_ADVISORY_APP_ID and GITHUB_ADVISORY_TOKEN")
            url = urlsplit(settings.dashboard_url)
            local_http = url.scheme == "http" and url.hostname in {"localhost", "127.0.0.1", "::1"}
            if (not url.hostname or not (url.scheme == "https" or local_http)
                    or url.username is not None or url.query or url.fragment):
                raise ValueError("Advisory checks require an HTTPS APPROVALFLOW_DASHBOARD_URL or an HTTP loopback URL")
            if any(check.app_id == settings.github_advisory_app_id for check in settings.policy.required_checks):
                raise ValueError("Use a dedicated GitHub App for advisory checks, separate from required CI producers")
        return settings
