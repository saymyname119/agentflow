# ApprovalFlow: three-minute project walkthrough

## The problem in one sentence

Passing tests alone does not tell a reviewer whether a change touches payment logic, authentication, infrastructure, or other areas that deserve attention.

## Before recording or presenting

Run `python start.py` from the repository; it prepares dependencies and the frontend for you. Open `http://127.0.0.1:8000`, then choose **Open review workspace** (or go directly to `/#/workspace`). The sample repository and PRs are fixtures, labeled as a demo. No GitHub account or model API key is needed. Restarting creates a fresh session. Use `python start.py --sandbox` when ready to try a real repository with guided setup.

## Show the workflow

1. **Explain the inbox (20 seconds).** Open PR #142, a sample checkout change. The required checks pass, yet the recommendation asks for human review because payment logic changed. This is the useful distinction from simply checking whether CI is green.
2. **Show the evidence (40 seconds).** Click `src/payments/checkout.py` in the finding. Inspect the five-request limit and expand the test file to see the sixth request get HTTP 429. The app verifies the evidence fingerprint before returning the diff. It does not run PR code or store raw patches in review records.
3. **Make a decision (30 seconds).** Select **Approve review**. Explain what you inspected in the reason field. Confirm the protected-file finding to enable approval. Open **Activity** to show the reviewer, risk acknowledgment and reason. Use **Recheck PR** to show that identical evidence preserves the sign-off.
4. **Change the CI result (30 seconds).** Select **#143**. Note the commit and the green READY result. Choose **Simulate failure** for the `test` check. The worker evaluates the same commit with one changed check. Point to **READY → BLOCKED** and the disabled approval button. **Simulate success** restores READY.
5. **Show why policy matters (20 seconds).** Select **#145** and simulate success. The PR moves from BLOCKED to REVIEW. The catalog code changed without a matching test update. A person must inspect and acknowledge the risk. The demo simulates inputs, and the worker computes each result.
6. **Show the evidence for the project (40 seconds).** Open Measured results. Explain the CI-only baseline, the synthetic scope of the 40 scenarios, and the PostgreSQL concurrency/recovery experiments. Do not present them as production savings.

## Technical questions worth preparing

**Why a database queue?** Jobs need durable state, deduplication and retries. PostgreSQL already provides transactions and conditional updates, so a separate broker would add operational cost without evidence that this workload needs one.

**How do you stop double decisions?** Update a decision only when its revision matches and it is still unresolved. The winning update and audit event commit in the same transaction. The measured experiment used 100 races with 32 simultaneous update attempts per race.

**How does crash recovery work?** A job has an expiring worker lease and a lease token. Another worker can reclaim expired work; an old worker cannot finish using its earlier token. The experiment simulates connection restarts and lease expiry, not OS failures.

**What if the PR changes?** Before approval, collect a fresh snapshot and compare its fingerprint, including head, base, CI, policy content and patch content. Mismatches require another recommendation. Use **Recheck PR** to fetch it without switching roles. The GitHub adapter also checks for torn reads while collecting evidence.

**What if GitHub accepts a publication but the response times out?** A durable publication reservation prevents automatic resubmission for that decision. The outcome stays uncertain for manual inspection. GitHub and PostgreSQL do not share a transaction, so this version deliberately does not claim exactly-once remote delivery.

**Where is the AI?** The core workflow is deterministic. A configurable OpenAI audit provides structured, line-anchored advisory findings in live mode; the fixture-backed demo disables it. When enabled, a completed and acknowledged report is required for approval, but cannot remove rule-based blockers. Model quality has not been independently benchmarked.

**What would you improve next?** Independently label real sandbox PRs, measure unnecessary escalations and reviewer disagreement, add explicit database migrations for schema evolution, and validate the live GitHub integration. Avoid claiming those steps are already complete.

## What is ready and what remains external

The local demo uses sample PRs and simulated checks with the actual policy engine, worker, database and UI. The guided sandbox reads GitHub PRs and records local decisions. GitHub publication and the optional external model require separate configuration. The demo never merges, posts to GitHub or calls a model.
