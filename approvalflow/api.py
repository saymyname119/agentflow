import hashlib
import hmac
import json
import asyncio
from contextlib import asynccontextmanager, suppress
from pathlib import Path
from typing import Literal

from fastapi import Depends, FastAPI, Header, HTTPException, Request
from pydantic import BaseModel, Field, ValidationError, field_validator
from starlette.concurrency import run_in_threadpool
from fastapi.responses import FileResponse
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from sqlalchemy.exc import SQLAlchemyError

from .config import Settings
from .comparison import compare_reviews
from .github import GitHub, is_advisory_check
from .models import REPOSITORY_PATTERN, normalize_repository
from .guardrails import GuardrailViolation, matching_snapshot, refresh_for_approval, require_reviewer
from .preview import preview_files
from .storage import Store
from .llm import LLMAuditor, audit_key


class PullRequestRef(BaseModel):
    repository: str = Field(pattern=REPOSITORY_PATTERN, max_length=256)
    number: int = Field(gt=0, le=2_147_483_647, strict=True)

    @field_validator("repository")
    @classmethod
    def canonical_repository(cls, value):
        return normalize_repository(value)


class Resolution(BaseModel):
    action: Literal["approve", "reject"]
    expected_revision: int = Field(gt=0)
    reason: str = Field(min_length=10, max_length=2000)
    expected_audit_id: str | None = None
    acknowledged_findings: list[str] = Field(default_factory=list, max_length=64)

    @field_validator("reason", mode="before")
    @classmethod
    def trim_reason(cls, value):
        return value.strip() if isinstance(value, str) else value


class DemoCheck(BaseModel):
    name: str = Field(min_length=1, max_length=256)
    app_id: int = Field(gt=0, strict=True)
    conclusion: Literal["success", "failure"]


def create_app(settings: Settings | None = None, store=None, github=None, auditor=None, run_worker=False):
    settings = settings or Settings.load()
    store = store or Store(settings.database_url)
    github = github or GitHub(settings.github_token)
    llm_enabled = settings.llm_audit_enabled and not settings.demo_mode
    demo_checks = settings.demo_mode and callable(getattr(github, "set_check", None))
    llm_key = audit_key(settings.llm_model)
    auditor = auditor or (LLMAuditor(settings.openai_api_key, settings.llm_model) if llm_enabled else None)

    def require_audit(decision_id, expected_id=None):
        if llm_enabled:
            report = store.llm_audit(decision_id, llm_key)
            if not report or report["state"] != "completed":
                raise HTTPException(409, "A completed LLM audit is required before approval")
            if expected_id is not None and report["id"] != expected_id:
                raise HTTPException(409, "Audit changed; inspect the current report")
            return report

    @asynccontextmanager
    async def lifespan(app):
        async def demo_worker():
            from .service import process_one
            while True:
                await run_in_threadpool(process_one, store, github, settings.policy)
                await asyncio.sleep(.5)
        task = asyncio.create_task(demo_worker()) if settings.demo_mode or run_worker else None
        try:
            yield
        finally:
            if task:
                task.cancel()
                with suppress(asyncio.CancelledError):
                    await task
            github.client.close() if hasattr(github, "client") else None
            store.engine.dispose()

    app = FastAPI(title="ApprovalFlow", version="0.3.0", lifespan=lifespan,
                  description="GitHub analysis and authenticated human sign-off. Optional explicit GitHub publication; never merges code.")

    @app.exception_handler(GuardrailViolation)
    async def guardrail_violation(request, exc):
        return JSONResponse(status_code=exc.status_code, content={"detail": str(exc)})

    def identity(authorization: str = Header(default="")):
        token = authorization.removeprefix("Bearer ") if authorization.startswith("Bearer ") else ""
        for name, secret in settings.reviewers.items():
            if hmac.compare_digest(token.encode(), secret.encode()):
                return name
        if hmac.compare_digest(token.encode(), settings.operator_token.encode()):
            return "operator"
        raise HTTPException(401, "Valid bearer token required")

    def operator(actor=Depends(identity)):
        if actor != "operator":
            raise HTTPException(403, "Operator role required")

    def allowed(repository):
        if repository.lower() not in settings.repositories:
            raise HTTPException(403, "Repository is not allowed")

    def decision_or_404(decision_id):
        decision = store.decision(decision_id)
        if decision is None:
            raise HTTPException(404, "Decision not found")
        allowed(decision["repository"])
        return decision

    @app.get("/health")
    def health():
        try:
            store.ping()
        except SQLAlchemyError:
            raise HTTPException(503, "Database unavailable")
        return {"status": "ok"}

    @app.get("/app-config")
    def app_config():
        config = {"demo": settings.demo_mode}
        if settings.demo_mode:
            # Demo credentials only authorize the isolated fixture database.
            config["demo_tokens"] = {"reviewer": settings.reviewers["demo-reviewer"], "operator": settings.operator_token}
        return config

    @app.get("/session")
    def session(actor=Depends(identity)):
        return {"actor": actor, "role": "operator" if actor == "operator" else "reviewer",
                "repositories": sorted(settings.repositories), "demo": settings.demo_mode,
                "demo_checks": demo_checks,
                "patch_preview_enabled": settings.demo_mode or (settings.patch_preview_enabled and actor != "operator"),
                "llm_audit_enabled": llm_enabled,
                "publication_enabled": settings.github_write_enabled, "policy": settings.policy.model_dump()}

    @app.post("/webhooks/github", status_code=202)
    async def webhook(request: Request, x_hub_signature_256: str = Header(default=""),
                      x_github_delivery: str = Header(default=""), x_github_event: str = Header(default="")):
        # Bound memory even when Content-Length is absent or dishonest.
        body = bytearray()
        async for chunk in request.stream():
            body.extend(chunk)
            if len(body) > 1_048_576:
                raise HTTPException(413, "Payload too large")
        expected = "sha256=" + hmac.new(settings.webhook_secret.encode(), body, hashlib.sha256).hexdigest()
        if not hmac.compare_digest(expected.encode(), x_hub_signature_256.encode()):
            raise HTTPException(401, "Invalid webhook signature")
        if not x_github_delivery or len(x_github_delivery) > 128:
            raise HTTPException(400, "Valid delivery ID required")
        try:
            payload = json.loads(body)
            if not isinstance(payload, dict):
                raise ValueError()
        except (ValueError, UnicodeDecodeError):
            raise HTTPException(400, "Invalid JSON object")
        action = payload.get("action")
        if action is not None and not isinstance(action, str):
            raise HTTPException(400, "Invalid event action")
        changes = payload.get("changes")
        pr_event = x_github_event == "pull_request" and (
            action in {"opened", "reopened", "synchronize", "ready_for_review", "converted_to_draft", "closed"}
            or (action == "edited" and isinstance(changes, dict) and ("base" in changes or "title" in changes)))
        check_event = x_github_event in {"check_run", "check_suite"} and payload.get("action") == "completed"
        if not pr_event and not check_event:
            return {"status": "ignored"}
        try:
            repository = payload["repository"]["full_name"]
            if pr_event:
                numbers = [payload["number"]]
            else:
                check = payload[x_github_event]
                if not isinstance(check, dict):
                    raise ValueError()
                if x_github_event == "check_run" and is_advisory_check(check):
                    return {"status": "ignored"}
                if x_github_event == "check_suite" and settings.github_advisory_app_id is not None:
                    # A completed advisory can complete its App's suite. Only CI producers
                    # configured in the policy can trigger reviews via suite events in this mode.
                    app = check.get("app")
                    if isinstance(app, dict) and all(
                        required.app_id != app.get("id") for required in settings.policy.required_checks
                    ):
                        return {"status": "ignored"}
                numbers = [p["number"] for p in check["pull_requests"]]
            if len(numbers) > 50:
                raise ValueError()
            refs = [PullRequestRef(repository=repository, number=n) for n in numbers]
        except (KeyError, TypeError, ValueError, ValidationError):
            raise HTTPException(400, "Invalid pull request reference")
        queued = []
        for ref in refs:
            allowed(ref.repository)
            job_id = x_github_delivery if pr_event else hashlib.sha256(f"{x_github_delivery}:{ref.number}".encode()).hexdigest()
            inserted = await run_in_threadpool(store.enqueue, job_id, ref.repository.lower(), ref.number)
            queued.append({"status": "queued" if inserted else "duplicate", "job_id": job_id})
        if pr_event:
            return queued[0]
        return {"jobs": queued}

    @app.post("/reviews", status_code=202, dependencies=[Depends(operator)])
    def request_review(ref: PullRequestRef):
        import uuid
        allowed(ref.repository)
        if settings.demo_mode:
            try:
                github.snapshot(ref.repository, ref.number)
            except ValueError as exc:
                raise HTTPException(422, str(exc)) from None
        job_id = uuid.uuid4().hex
        store.enqueue(job_id, ref.repository.lower(), ref.number)
        return {"job_id": job_id}

    @app.get("/jobs/{job_id}", dependencies=[Depends(identity)])
    def get_job(job_id: str):
        job = store.job(job_id)
        if not job:
            raise HTTPException(404, "Job not found")
        allowed(job["repository"])
        return {k: v for k, v in job.items() if k != "lease_token"}

    @app.get("/decisions", dependencies=[Depends(identity)])
    def list_decisions(include: str | None = None):
        rows = store.recent(settings.repositories)
        # A link from GitHub can refer to an older decision outside the recent inbox.
        if include and not any(row["id"] == include for row in rows):
            linked = store.decision(include)
            if linked and linked["repository"].lower() in settings.repositories:
                rows.append(linked)
        return rows

    @app.get("/decisions/{decision_id}", dependencies=[Depends(identity)])
    def get_decision(decision_id: str):
        decision = decision_or_404(decision_id)
        return {**decision, "is_current": store.is_current(decision_id),
                "comparison": compare_reviews(store.previous_decision(decision), decision),
                "llm_audit": store.llm_audit(decision_id, llm_key) if llm_enabled else None,
                "audit": store.events(decision_id), "publication": store.publication(decision_id)}

    @app.get("/decisions/{decision_id}/patches")
    def patches(decision_id: str, actor=Depends(identity)):
        if not settings.demo_mode and (not settings.patch_preview_enabled or actor == "operator"):
            raise HTTPException(403, "Source preview is unavailable for this connection")
        decision = decision_or_404(decision_id)
        snapshot = matching_snapshot(decision, github, settings.policy)
        return JSONResponse({"files": list(preview_files(snapshot))},
                            headers={"Cache-Control": "private, no-store"})

    def queue_recheck(decision_id, actor, change=None):
        decision = decision_or_404(decision_id)
        reason = "Requested fresh pull request evidence."
        if change:
            if not any(r.name == change.name and r.app_id == change.app_id for r in settings.policy.required_checks):
                raise HTTPException(422, "Choose a required demo check")
            reason = f"Simulated {change.name} (app {change.app_id}) → {change.conclusion} in the demo."
        with store.recheck(decision, actor, reason) as job_id:
            if not job_id:
                raise HTTPException(409, "A newer review exists or is in progress. Refresh the inbox.")
            if change:
                try:
                    github.set_check(decision["repository"], decision["number"], change.name,
                                     change.app_id, change.conclusion)
                except ValueError:
                    raise HTTPException(422, "Unknown demo check") from None
        return {"job_id": job_id}

    @app.post("/decisions/{decision_id}/recheck", status_code=202)
    def recheck(decision_id: str, actor=Depends(identity)):
        return queue_recheck(decision_id, actor)

    if demo_checks:
        @app.post("/decisions/{decision_id}/demo-check", status_code=202)
        def change_demo_check(decision_id: str, change: DemoCheck, actor=Depends(identity)):
            return queue_recheck(decision_id, actor, change)

    @app.post("/decisions/{decision_id}/llm-audit")
    def run_llm_audit(decision_id: str, actor=Depends(identity)):
        if not llm_enabled:
            raise HTTPException(403, "LLM audit is disabled; configure it on the server")
        decision = decision_or_404(decision_id)
        require_reviewer(actor, decision["author"])
        current = refresh_for_approval(decision, store, github, settings.policy)
        existing = store.llm_audit(decision_id, llm_key)
        if existing:
            return existing
        if not store.reserve_audit(decision_id, llm_key, actor):
            raise HTTPException(409, "Audit already reserved or review superseded")
        try:
            report = auditor.audit(current)
            # The model can take seconds; evidence and the current-review pointer may change.
            refresh_for_approval(decision, store, github, settings.policy)
        except Exception:
            store.finish_audit(decision_id, llm_key, actor)
            raise HTTPException(503, "Audit unavailable or evidence changed; request a fresh review before retrying")
        store.finish_audit(decision_id, llm_key, actor, report)
        return store.llm_audit(decision_id, llm_key)

    @app.post("/decisions/{decision_id}/resolve")
    def resolve(decision_id: str, resolution: Resolution, actor=Depends(identity)):
        decision = decision_or_404(decision_id)
        require_reviewer(actor, decision["author"])
        acknowledged = []
        if resolution.action == "approve":
            findings = decision["recommendation"]["findings"]
            acknowledged = sorted({f["code"] for f in findings if f["severity"] == "review"})
            if decision["recommendation"]["outcome"] == "BLOCKED":
                raise HTTPException(409, "Required safety checks are blocked")
            if sorted(resolution.acknowledged_findings) != acknowledged:
                raise HTTPException(422, "Inspect and acknowledge every review finding before approval")
            refresh_for_approval(decision, store, github, settings.policy)
            if llm_enabled and resolution.expected_audit_id is None:
                raise HTTPException(409, "Inspect and acknowledge the completed LLM audit before approval")
            require_audit(decision_id, resolution.expected_audit_id)
        if not store.resolve(decision_id, resolution.expected_revision, actor, resolution.action, resolution.reason,
                             acknowledged_findings=acknowledged):
            raise HTTPException(409, "Decision superseded, already resolved or revision changed")
        return {"resolution": resolution.action, "revision": resolution.expected_revision + 1,
                "github_action": "none", "reviewer": actor}

    @app.post("/decisions/{decision_id}/publish")
    def publish(decision_id: str, actor=Depends(identity)):
        if not settings.github_write_enabled:
            raise HTTPException(403, "GitHub publication is disabled on this server")
        decision = decision_or_404(decision_id)
        approvals = [e for e in store.events(decision_id) if e["action"] == "approve"]
        if actor == "operator" or not approvals or approvals[-1]["actor"] != actor or decision["resolution"] != "approve":
            raise HTTPException(403, "Only the approving named reviewer may publish an approved decision")
        existing = store.publication(decision_id)
        if existing:
            if existing["state"] == "published":
                return existing
            raise HTTPException(409, "Publication is in progress or uncertain; inspect GitHub before any further submission")
        require_reviewer(actor, decision["author"])
        current = refresh_for_approval(decision, store, github, settings.policy)
        require_audit(decision_id)
        if not store.reserve_publication(decision_id):
            raise HTTPException(409, "Decision superseded or publication already reserved for this commit. "
                                     "Refresh the review and inspect GitHub before any further submission.")
        try:
            result = github.publish_approval(current, decision_id, actor, approvals[-1]["reason"])
        except Exception as exc:
            # Never retry a potentially accepted external write automatically.
            store.finish_publication(decision_id, actor, error=type(exc).__name__)
            raise HTTPException(503, "GitHub publication outcome is uncertain; inspect GitHub manually")
        store.finish_publication(decision_id, actor, result=result)
        return store.publication(decision_id)

    frontend = Path(__file__).resolve().parent / "web"
    # Source checkouts use Vite's build folder; packaged installations include web/.
    if not (frontend / "index.html").exists():
        frontend = Path(__file__).resolve().parents[1] / "frontend" / "dist"
    if (frontend / "index.html").exists():
        app.mount("/assets", StaticFiles(directory=frontend / "assets"), name="assets")

        @app.get("/", include_in_schema=False)
        def console():
            return FileResponse(frontend / "index.html", headers={"Cache-Control": "no-cache"})

    return app
