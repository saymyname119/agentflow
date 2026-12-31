# ApprovalFlow

An explainable GitHub pull-request approval agent built with **React, TypeScript, Python, FastAPI and PostgreSQL**. It gathers review evidence, clears routine changes for sign-off, and sends uncertain or sensitive changes to a person.

[![Tests](https://github.com/saymyname119/agentflow/actions/workflows/test.yml/badge.svg)](https://github.com/saymyname119/agentflow/actions/workflows/test.yml)

See the [phased release record](docs/RELEASE.md) for verified results and remaining deployment boundaries.

## Start here

Install **Git**, **Python 3.11+** and **Node.js 22.12+**, then run:

```sh
git clone https://github.com/saymyname119/agentflow.git
cd agentflow
python start.py
```

The launcher installs missing dependencies, builds the UI, and starts the credential-free demo. Open **http://127.0.0.1:8000** and choose **Open review workspace**. Later launches reuse the installed environment and unchanged build. Press **Ctrl+C** to stop. No GitHub account, database server, Docker or API key is needed for this path.

To try real GitHub pull requests instead:

```powershell
python start.py --sandbox
```

Press Enter at the token prompt for a public repository. For a private repository, enter a scoped GitHub read token. The wizard asks for your repository and PR, fetches its CI checks, and lets you choose which producer and check to require. It then starts the API and worker together. See [local sandbox setup](docs/SETUP.md#real-github-sandbox-guided-setup) for the remaining prompts and how to connect to the console.

The React console includes a searchable review inbox, commit-bound CI evidence, risk explanations, a diff viewer, reviewer decisions, activity history, a trusted-policy view, and measured results. The demo runs the same policy, database and decision code with local sample inputs.

![ApprovalFlow product overview](docs/product-overview.png)

Choose **Open review workspace** or visit `/#/workspace` directly. The dark, frosted glass panels keep the PR list, the selected change and its evidence together. The layout adapts to desktop and phone screens. Press **Ctrl+K** to search, then use **Previous pull request** and **Next pull request** to move through the filtered list.

![ApprovalFlow review workspace](docs/review-workspace.png)

**Small architecture:** one service, one worker from the same package, one database. No Redis, vector database, microservices or agent framework.

See [the approval guardrail system](docs/GUARDRAILS.md) for the input, evidence, policy, identity, freshness, concurrency and optional LLM audit boundaries.

## Open the working demo

From this directory:

```powershell
python start.py
```

Open **http://127.0.0.1:8000** and choose **Open review workspace**. The demo signs in automatically as a sample reviewer.

1. Open **#143** and choose **Simulate failure** next to **Demo CI**. The worker evaluates a failing check on the same commit. Inspect **READY → BLOCKED** and the disabled approval control. Choose **Simulate success** to restore the check.
2. On **#145**, simulate success. Green CI still leaves a **REVIEW** finding because the source change lacks a matching test update.
3. On **#142**, select a flagged path to inspect the diff. In **Approve review**, confirm the risk you inspected and give a reason. **Activity** shows the acknowledgement and sign-off. You can also reject with a reason.

**Refresh** reloads saved results. **Recheck PR** queues fresh evidence for the selected PR without changing accounts. An operator can submit a new PR through **New review**. The simulation controls exist only in the isolated demo.

This is a local demo, not a deployed GitHub integration. Every restart creates a separate SQLite fixture database under ignored `.demo/`. Demo credentials authorize only that demo service; publication is disabled even if the live-mode environment enables it. No real GitHub requests are made. To start over, stop the server and run the command again.

The launcher handles fresh checkouts too. See [the three-minute walkthrough](docs/DEMO.md) for an interview demonstration and the design decisions worth discussing.

## What works

- Reads live pull-request metadata, all changed-file pages, and latest check runs from GitHub.
- Verifies required CI by **check name, GitHub app ID and exact head commit**.
- Combines size limits, sensitive paths, rename history, test additions/removals, missing patches, credential markers and risky operations into an explanation.
- Accepts signed GitHub pull-request and CI-completion webhooks; repeated delivery IDs create one job.
- Stores work before acknowledging it. Workers use expiring leases, bounded retries and a visible dead-letter state.
- Separates operator and named reviewer credentials; authors cannot sign off their own changes.
- Refreshes GitHub evidence before approval. A changed commit, base, CI result or policy invalidates the earlier recommendation.
- Compares each recommendation with the preceding review of the same PR. The workspace shows changes in outcome, CI, commits, policy versions, and findings.
- Uses database compare-and-swap updates so simultaneous reviewers cannot create conflicting resolutions. Records the winning decision and audit event in one transaction.
- Serializes current-review changes per pull request. Workers retry when another job replaces or confirms the current evidence during collection.
- Stores file metadata and findings without saving raw patches. On-demand diff previews require the freshly fetched evidence fingerprint to match the reviewed snapshot.
- Optionally publishes a human-approved review to GitHub. A persistent reservation prevents duplicate submissions for that decision and blocks new attempts on the same PR and commit while an earlier result is unresolved.
- Optionally shows each recommendation in the GitHub PR's Checks tab, with the policy findings and a link to the recorded review.

`READY` requires a named reviewer's reason. `REVIEW` also requires acknowledgement of each review finding before approval. The API validates the checklist and saves it with the decision in one transaction. `BLOCKED` prevents approval. Rejection always requires a reason. Human approval is recorded locally. A separate explicit action can publish an `APPROVE` review to GitHub when enabled. The service never merges code.

### Inspecting source changes

In live mode, **Files changed** links to a GitHub comparison of the reviewed base and head commits. Inline preview is available in the demo and for the named reviewer in an anonymous public-repository sandbox. For token-backed sandboxes and standalone deployments, it is off by default. Set `PATCH_PREVIEW_ENABLED=true` only if **every named reviewer may read source in every allowed repository**. Operators in live mode use GitHub links.

Opening a file requests a fresh snapshot. Changed evidence returns a conflict so a newer diff cannot appear under an older recommendation. The preview endpoint uses `Cache-Control: private, no-store` and omits patches over 128,000 bytes, with a 1,000,000-byte total patch budget. It withholds recognized credential markers and selected key and environment filenames. These filters are incomplete and cannot guarantee removal of all secrets. The browser keeps the preview in memory while the file panel is open.

The core workflow uses **deterministic rules**. An optional OpenAI-powered code audit adds structured findings with validated added-line references. It cannot remove blockers or approve changes. The demo remains credential-free and never calls a model. Neither rules nor model findings prove correctness or test coverage.

## Optional LLM audit

Set `LLM_AUDIT_ENABLED=true`, `OPENAI_API_KEY` and `LLM_MODEL` in the server environment. Choose a model available to your account that supports the Responses API and structured outputs. Restart the API. In a current, unblocked review, open **LLM audit**, run the audit, inspect its findings and acknowledge the report before approving with a reason. Enabling the feature makes a completed report mandatory for both approval and publication; unavailable audits never silently bypass it.

This sends the PR diff to OpenAI. Enable it only for authorized code. The adapter sets `store=false`, sends no tools, has a 60 KB input budget and 2,500 output-token cap, and permits one paid attempt per recommendation/configuration. Failures and interrupted requests require a fresh recommendation; there is no automatic retry. Configure provider spend limits separately. See [LLM audit setup, scope and tests](docs/LLM_AUDIT.md). No live model call or independent quality benchmark has been performed.

## Developer commands

The launcher is sufficient to try the app. For development and tests, use the environment it creates (Windows commands below):

```powershell
.\.venv\Scripts\python.exe -m pip install -e '.[test]'
cd frontend
npm ci
npm test
npm run build
cd ..
.\.venv\Scripts\python.exe -m approvalflow.cli evaluate examples/docs-pr.json
.\.venv\Scripts\python.exe evaluation/run.py
.\.venv\Scripts\python.exe -m pytest -q
.\.venv\Scripts\python.exe -m approvalflow.cli demo
```

On macOS/Linux, use `.venv/bin/python` instead. For the environment where this project was created, a tested virtual environment also exists at `../.venv`.

`requirements-tested.txt` records the exact dependency versions used for verification. To reproduce those versions, install that file before installing this package with `pip install --no-deps -e .`.

The sample prints a `READY` recommendation with the policy version and reason. The evaluation writes `evaluation/results.json` with every input scenario, expected result, prediction, baseline prediction and timing scope.

The production frontend build is served by FastAPI, so you do not need a second server. Full integration tests expect that build to exist. For frontend development, run `npm run dev` from `frontend/` alongside the API/demo on port 8000; Vite proxies the application endpoints to the local service.

## Run with GitHub

For a local sandbox, use `python start.py --sandbox`; it replaces the manual environment and multi-terminal setup below. The following instructions are for independently managed API/worker deployments.

1. Configure `policy.json` **on the server**, not from a pull request. Replace the example required check `test` and app ID `15368` with the exact checks and producer IDs observed in your repository. Matrix jobs may have names such as `test (sqlite)` and `test (postgres)`; list each required job separately.
2. Generate separate secrets using `python -c "import secrets; print(secrets.token_hex(32))"`. Configure the variables from `.env.example`. Native commands read exported environment variables; they do not load `.env` automatically.
3. Give `GITHUB_TOKEN` read access to the intended repository's pull requests, contents and checks. Supply an installation access token or fine-grained token yourself; automatic GitHub App token minting/renewal is not implemented.
4. Start the API with `approvalflow serve` and the worker with `approvalflow worker` in another terminal. Both must use the same database and policy.
5. Open `http://localhost:8000` for the review console and connect using a configured reviewer/operator token. Tokens stay in tab memory; a reload requires reconnecting in live mode. The interactive API reference remains at `/docs`. Protected endpoints take `Authorization: Bearer <token>` in the request header.
6. For webhooks, expose the API through your own HTTPS ingress. Set `/webhooks/github` as the destination, configure `WEBHOOK_SECRET`, and subscribe to pull requests plus completed check runs/check suites. GitHub checks for forked changes may omit associated PRs; submit a manual review request in that case.
7. Optional publication: set `GITHUB_WRITE_ENABLED=true` and grant the token pull-request write permission. After local sign-off, the same named reviewer can call the publish endpoint. GitHub attributes the posted review to the configured token's account/App; its body identifies the local reviewer. No GitHub write was performed during development.

### Publish advisory check results

1. Install a dedicated GitHub App on the allowed repositories. Give it repository **Checks: Read and write** access. Keep the app separate from the CI producers required by your review policy. [GitHub App installation authentication](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/authenticating-as-a-github-app-installation).
2. Set `GITHUB_ADVISORY_APP_ID` to the app's numeric ID and `GITHUB_ADVISORY_TOKEN` to its installation access token. Renew the token when it expires and restart the worker. Continue to use `GITHUB_TOKEN` for the regular GitHub reads.
3. Set `APPROVALFLOW_DASHBOARD_URL` to the base URL reviewers use to reach the console. Restart the API and worker with the same settings. Queue a review and look for **ApprovalFlow advisory (PR #N)** under **Checks** on the inspected commit.

The check uses a neutral GitHub conclusion and displays the policy outcome and reasons in its summary. If a prior review exists, the summary includes the outcome transition and up to five CI changes. Keep GitHub's required checks and reviewer rules configured separately. The details link opens the exact saved recommendation after sign-in, including older reviews. New recommendations on the same PR and commit update the existing check. An advisory failure leaves the saved recommendation usable and logs `advisory_failed`. Queue a fresh review after fixing the cause. Advisory output is available in the standalone worker. The offline demo and guided sandbox remain read-only with respect to GitHub.

For Docker, copy `.env.example` to `.env`, fill in the values and run:

```text
docker compose up --build
```

Compose binds the API to localhost and keeps PostgreSQL private. Use a hex database password to avoid URL-escaping ambiguity. Local Compose verification processed a public GitHub PR through the containerized worker and confirmed that the saved review survived container recreation. The backend suite also runs against a native isolated PostgreSQL 18 instance.

## API workflow

| Action | Endpoint | Credential |
| --- | --- | --- |
| Queue live PR analysis | `POST /reviews` with `repository` and `number` | Operator |
| Inspect queued/retrying/dead work | `GET /jobs/{job_id}` | Operator or reviewer |
| List recent recommendations | `GET /decisions` | Operator or reviewer |
| Inspect evidence and audit history | `GET /decisions/{id}` | Operator or reviewer |
| Load matching source previews | `GET /decisions/{id}/patches` | Named reviewer with preview enabled, or demo |
| Recheck a current PR | `POST /decisions/{id}/recheck` | Operator or reviewer |
| Sign off or reject | `POST /decisions/{id}/resolve` | Named reviewer |
| Publish the signed-off review to GitHub | `POST /decisions/{id}/publish` | Same approving reviewer; publication enabled |

Resolution body:

```json
{"action":"approve","expected_revision":1,"reason":"Inspected the change and supporting test results"}
```

For `REVIEW` approval also send `acknowledged_findings`, listing each distinct code with severity `review` exactly once, for example `["sensitive_paths", "test_gap"]`. Missing, duplicated or extra codes return HTTP 422. The checklist records the reviewer's attestation. It cannot establish how carefully someone read the code.

Approval refreshes the evidence and expires after one hour. Rejection does not require a successful GitHub refresh. Rechecking an unchanged PR preserves the current rejection or unexpired approval. New evidence starts a new review and keeps earlier decisions in history. A worker whose fetch races with a newer result must fetch again. Branch protection remains necessary for any later merge.

Publication refreshes evidence again and submits a review with `commit_id` set explicitly. A database reservation allows only one submission attempt per decision. A timeout, rejected write, crash during submission or failed confirmation leaves the attempt `uncertain` or `sending`; the service refuses automatic resubmission. Inspect GitHub manually using the `approvalflow:<decision_id>` marker in the review body. This intentionally favors avoiding duplicate external writes over automatic recovery. There is no administrative reset endpoint in this version.

## Architecture and deliberate tradeoffs

```mermaid
flowchart LR
    G[Signed GitHub event] --> A[FastAPI]
    A --> D[(PostgreSQL jobs)]
    D --> W[Lease-based worker]
    W --> E[Read fresh GitHub evidence]
    E --> P[Pure policy evaluator]
    P --> R[(Recommendation and audit)]
    H[Named human reviewer] --> F[Refresh evidence and resolve]
    R --> F
    F --> R
```

Database jobs remove the need for a separate broker at this scale. Claiming a job and resolving a decision use conditional updates checked by the database. Delivery IDs deduplicate ingress; request IDs deduplicate repeated processing after a crash. An old worker cannot complete a job after another worker acquires its lease. Worker leases last 120 seconds; slow evidence collection can lose its lease and be retried rather than overwrite a newer result.

Recommendation creation, audit insertion and job completion now share one fenced transaction. A small `review_heads` table serializes recommendation creation, reviewer decisions and publication reservations for each PR. Older records remain available for audit, and the API marks them `is_current: false`. Their decision controls are disabled.

Transient GitHub failures retry at increasing delays, up to five attempts. Exhausted work is visible as `dead`; an operator can submit a fresh request after resolving the cause. Completed CI events trigger fresh analysis instead of leaving the original pending-CI recommendation as the final result. The earlier record stays available for audit.

Trusted policy is loaded once per process; restart the API and worker after a change. Policy content, not just the version label, contributes to the evidence fingerprint. Raw patch text contributes to that hash but is not persisted.

Fingerprints normalize list order and also bind the evaluator engine version. Increment `POLICY_ENGINE_VERSION` when evaluator logic changes. GitHub patches are checked against reported addition/deletion counts; incomplete patches receive a review finding while visible content still undergoes credential/risk scanning. `/health` verifies database readiness and reports 503 when that check fails; it is not a live worker or GitHub availability probe.

## Verified evidence

See `evaluation/results.json`, `evaluation/reliability-results.json` and `evaluation/verification.json` for measured results. `RESUME_POINTS.md` translates these experiments into recruiter-readable bullets. Numbers describe local synthetic experiments, not deployed users or measured team savings.

To reproduce the PostgreSQL suite, point `TEST_DATABASE_URL` to a **disposable database**: its application tables are cleared before each database test. Then run `pytest -q`. CI includes separate SQLite and PostgreSQL jobs; see the release record and Actions badge for verified remote runs.

The [backend audit](docs/BACKEND_AUDIT.md) records reproduced issues, corrections, verification and the goals that still require live validation.

The frontend has behavior tests for search, filtering, blocked approvals, reason validation, stale-evidence conflicts, queue completion, authentication and navigation. The responsive console was also checked in the browser at desktop and phone widths. The CI workflow builds and tests the frontend, then runs backend verification on both databases using the same built console.

The reliability experiment requires its own empty database:

```powershell
$env:RELIABILITY_DATABASE_URL = 'postgresql+psycopg://user:password@localhost/approvalflow_reliability'
python evaluation/reliability.py
```

## Limits that matter

- The 40 evaluation cases are authored regression fixtures, not an independent safety dataset. Real-world false-ready and false-escalation rates remain unmeasured.
- The test signal compares module paths, filenames and extensions after normalizing conventional source and test folders. Ambiguous, renamed or unrelated test updates require closer review. Nonstandard layouts may escalate valid changes. A match cannot establish test execution or coverage.
- Risk and credential patterns are limited heuristics; they can miss issues or escalate harmless text. Available patches are not full-repository analysis. Count mismatches identify incomplete patches, but matching counts do not prove complete semantic context or code safety.
- Required check runs must be configured explicitly. Legacy commit-status contexts, branch-protection discovery and organization-wide policy inheritance are not implemented.
- A shared GitHub token and environment-provisioned reviewer credentials suit a single trusted team. This is not a multi-tenant SaaS or OAuth identity service.
- GitHub reads and review creation cannot be one atomic transaction. A push can arrive between the final read and publication; the review is tied to the inspected commit. Configure stale-approval dismissal and branch protection on GitHub. Optional publication is tested with a mock GitHub transport, not a live write.
- The audit log is append-only through the API, not cryptographically tamper-proof. The database administrator can modify it.
- Runtime table creation supports this initial schema. Add explicit migrations before evolving a deployed database.

Next useful milestone: run on a sandbox repository with independently labeled real pull requests, then measure actual reviewer time and disagreement. That evidence is more valuable than adding more services.

## GitHub API references

- [Validate signed webhook deliveries](https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries)
- [Pull request API](https://docs.github.com/en/rest/pulls/pulls)
- [Check runs API](https://docs.github.com/en/rest/checks/runs)
- [Pull request review API](https://docs.github.com/en/rest/pulls/reviews)

## Project layout

`frontend/` contains the React/TypeScript console and behavior tests. `approvalflow/` contains the API, policy, GitHub adapter, database, worker and isolated demo. `tests/` covers unsafe decisions, signatures, stale evidence, pagination, concurrent claims, resolution races, retry limits, restarts and console integration. `evaluation/` holds labeled scenarios and reproducible experiments. `PROJECT_BRIEF.md` preserves the project goals and resume-writing rule.
