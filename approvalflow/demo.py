"""Isolated fixture-backed product demo. Never connects to GitHub."""
import hashlib
import secrets
import time
from difflib import unified_diff
from pathlib import Path
from threading import Lock

from sqlalchemy import update

from .api import create_app
from .config import Settings
from .models import ChangedFile, Policy, Snapshot
from .patches import added_lines, patch_is_complete
from .policy import evaluate
from .storage import Store, decisions

REVIEWER_TOKEN = "demo-reviewer-local-fixtures-only-0001"
OPERATOR_TOKEN = "demo-operator-local-fixtures-only-0002"


def _change(filename, before, after):
    # GitHub includes unified diff hunks without the two file headers.
    diff = unified_diff(before.splitlines(), after.splitlines(), lineterm="")
    patch = "\n".join(list(diff)[2:])
    file = ChangedFile(filename=filename, status="modified" if before else "added",
                       additions=len(added_lines(patch)), deletions=sum(
                           line.startswith("-") for line in patch.split("\n")), patch=patch)
    file.patch_complete = patch_is_complete(file)
    return file


def _sample(number, title, author, files, *, test="success"):
    # A CI rerun on the same source must keep the inspected commit unchanged.
    content = "\n".join(file.model_dump_json() for file in files)
    head = hashlib.sha256(content.encode()).hexdigest()[:40]
    return Snapshot(
        repository="tanay-labs/commerce-api", number=number, title=title, author=author,
        head_sha=head, base_sha=hashlib.sha256(b"commerce-api-base").hexdigest()[:40],
        mergeable=True, files=files,
        checks=[{"name": name, "app_id": 15368, "status": "completed", "conclusion": result,
                 "head_sha": head} for name, result in (("test", test), ("lint", "success"),
                                                       ("security-scan", "success"))],
    )


def fixtures():
    checkout_test = """def test_checkout(client, cart):
    response = client.post("/checkout", json=cart)
    assert response.status_code == 201
"""
    return [
        _sample(142, "Add rate limiting to the checkout API", "maya-dev", [
            _change("src/payments/checkout.py",
                    """def checkout(user, cart):
    return create_order(user, cart)
""",
                    """def checkout(user, cart):
    key = f"checkout:{user.id}"
    if not limiter.allow(key, limit=5, window_seconds=60):
        raise HTTPException(status_code=429, detail="Try again in a minute")
    return create_order(user, cart)
"""),
            _change("tests/payments/test_checkout.py", checkout_test, checkout_test + """

def test_checkout_rate_limit(client, cart):
    for _ in range(5):
        assert client.post("/checkout", json=cart).status_code == 201
    throttled = client.post("/checkout", json=cart)
    assert throttled.status_code == 429
"""),
            _change("docs/checkout.md", "# POST /checkout\n",
                    "# POST /checkout\n\nEach account can submit five orders per minute.\n"
                    "Further attempts return HTTP 429 before payment processing."),
        ]),
        _sample(143, "Clarify local development setup", "eli-chen", [
            _change("docs/development.md", "# Local setup\n\nStart the API.",
                    "# Local setup\n\n1. Create a virtual environment with Python 3.11 or later.\n"
                    "2. Install dependencies from requirements.txt.\n"
                    "3. Start the API with python -m uvicorn app:api --reload."),
        ]),
        _sample(144, "Update authentication token expiry", "sara-k", [
            _change("src/auth/tokens.py", "ACCESS_TOKEN_TTL = timedelta(hours=1)",
                    "ACCESS_TOKEN_TTL = timedelta(minutes=15)"),
        ]),
        _sample(145, "Add pagination to the product catalog", "arjun-dev", [
            _change("src/catalog.py", "def products():\n    return catalog.all()",
                    "def products(page=1, page_size=20):\n"
                    "    offset = (page - 1) * page_size\n"
                    "    return catalog.order_by(Product.id).offset(offset).limit(page_size).all()"),
        ], test="failure"),
        _sample(146, "Add an index for order lookups", "maya-dev", [
            _change("db/migrations/008_order_index.sql", "",
                    "CREATE INDEX orders_by_account_date\n    ON orders (account_id, created_at DESC);"),
        ]),
        _sample(147, "Cover empty carts in checkout tests", "eli-chen", [
            _change("tests/test_checkout.py", checkout_test, checkout_test + """

def test_empty_cart(client):
    response = client.post("/checkout", json={"items": []})
    assert response.status_code == 422
"""),
        ]),
        _sample(148, "Refresh dependency lockfile", "sara-k", [
            _change("uv.lock", '[[package]]\nname = "httpx"\nversion = "0.28.0"',
                    '[[package]]\nname = "httpx"\nversion = "0.28.1"'),
        ]),
        _sample(149, "Remove unused feature flag", "arjun-dev", [
            _change("docs/feature-flags.md", "# Feature flags\n\n- catalog_filters\n- legacy_cart",
                    "# Feature flags\n\n- catalog_filters"),
        ]),
    ]


class DemoGitHub:
    def __init__(self, snapshots):
        self._lock = Lock()
        self._snapshots = {(s.repository, s.number): s.model_copy(deep=True) for s in snapshots}

    def _get(self, repository, number):
        try:
            return self._snapshots[(repository, number)]
        except KeyError:
            raise ValueError("Unknown demo pull request") from None

    def snapshot(self, repository, number):
        with self._lock:
            return self._get(repository, number).model_copy(deep=True)

    def set_check(self, repository, number, name, app_id, conclusion):
        if conclusion not in ("success", "failure"):
            raise ValueError("Use success or failure for a simulated check")
        with self._lock:
            snapshot = self._get(repository, number)
            matches = [check for check in snapshot.checks if check.name == name
                       and check.app_id == app_id and check.head_sha == snapshot.head_sha]
            if len(matches) != 1 or matches[0].status != "completed":
                raise ValueError("Expected one completed demo check on this commit")
            check = matches[0]
            previous = check.conclusion
            check.conclusion = conclusion
            return previous

    def publish_approval(self, *_):
        raise RuntimeError("Demo mode never publishes to GitHub")


def create_demo_app(database_url=None):
    if database_url is None:
        workspace = Path(".demo")
        workspace.mkdir(exist_ok=True)
        database_url = "sqlite:///" + (workspace / f"session-{secrets.token_hex(6)}.db").resolve().as_posix()
    policy = Policy(version="2026-10-28.1", required_checks=[{"name": "test", "app_id": 15368}, {"name": "lint", "app_id": 15368}])
    settings = Settings(database_url=database_url, webhook_secret="demo-webhook-fixture-only-00000000",
                        operator_token=OPERATOR_TOKEN, reviewers={"demo-reviewer": REVIEWER_TOKEN},
                        repositories={"tanay-labs/commerce-api"}, policy=policy, demo_mode=True)
    store, snapshots = Store(database_url), fixtures()
    now = time.time()
    for index, snapshot in enumerate(snapshots):
        key = store.record(snapshot, evaluate(snapshot, policy), policy)
        with store.engine.begin() as db:
            db.execute(update(decisions).where(decisions.c.id == key).values(created_at=now - 60 * (index * 5 + 3)))
        if snapshot.number in {147, 149}:
            store.resolve(key, 1, "demo-reviewer", "approve", "Reviewed the changes and supporting test results.")
    return create_app(settings, store, DemoGitHub(snapshots))
