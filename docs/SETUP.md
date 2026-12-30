# Start ApprovalFlow

Install Git, Python 3.11+ and Node.js 22.12+. The first launch downloads dependencies and builds the frontend. Later launches reuse the installed dependencies and cached build.

## Local demo: one command

```sh
git clone https://github.com/saymyname119/agentflow.git
cd agentflow
python start.py
```

Open http://127.0.0.1:8000/#/workspace. It signs in automatically and includes sample PRs. Try **#143 → Simulate failure → Simulate success** to see the recommendation change on the same commit. Select a finding on **#142** to inspect the sample diff, acknowledge the risk and give your reason for approval. The demo never calls GitHub or a model.

If port 8000 is already occupied, stop that server or use `python start.py --port 8001`. Press Ctrl+C in the launch terminal to stop.

## Real GitHub sandbox: guided setup

Choose a repository with an existing pull request and at least one CI check. The wizard can read a public repository without a token, subject to GitHub's public API limits. To read a private repository, use a repository-scoped token with read access to pull requests, contents and checks.

```sh
python start.py --sandbox --port 8001
```

The wizard asks for:

1. Press Enter for a public repo, or enter your GitHub read token privately. The token stays in memory. If `GITHUB_TOKEN` is already set, the wizard uses it.
2. Enter your repository URL or `owner/name`, then the number of an existing PR.
3. Enter the number of each CI check you trust and want to require. The list comes from the PR's actual head commit and includes the producer's GitHub App ID.
4. The named reviewer's GitHub login. Reviewing your own PR remains prohibited.
5. A Smee channel URL, or Enter to skip webhook setup for now.

It generates the other credentials automatically, saves them in ignored `.local/sandbox.json`, queues your chosen PR, and starts the API and worker together. This sandbox mode always disables GitHub publication and external LLM calls. It does not change your tracked policy or existing demo database.

Open the printed workspace URL, such as http://127.0.0.1:8001/#/workspace. In the connect dialog, paste `reviewer_token` from `.local/sandbox.json` to inspect the queued PR. To queue another real PR, connect with `operator_token`, select **New review**, and enter its number. The config contains local access tokens and the webhook secret. Keep it private and close it before sharing your screen. The local SQLite database holds your sandbox history in `.local/sandbox.db`.

Select **Recheck PR** as a reviewer to fetch current evidence for a PR already in the inbox. **Refresh** only reloads stored results. **Files changed** links to the exact GitHub comparison. Anonymous public-repository sandboxes also show inline diffs for reviewers. With a GitHub token, set `PATCH_PREVIEW_ENABLED=true` before launch only if the local reviewer is authorized to read every allowed repository's source. The browser fetches a fresh diff on demand, so a changed snapshot requires a recheck.

Press Ctrl+C in the terminal to stop the server. Rerun the same command to reuse the saved setup. Add `--reset` to change the repository, PR, trusted checks or forwarding URL while keeping the local review history.

## Add automatic webhooks once

Open https://smee.io and select **Start a new channel**. Paste that channel's URL into the wizard. The launcher downloads a pinned Smee client and starts forwarding automatically; no extra terminal command is needed. Only use disposable sandbox data with a webhook proxy.

In the sandbox repository, choose **Settings → Webhooks → Add webhook**:

| Field | Value |
| --- | --- |
| Payload URL | The Smee channel URL you gave the wizard |
| Content type | `application/json` |
| Secret | `webhook_secret` from `.local/sandbox.json` |
| Individual events | Pull requests, Check runs, Check suites |
| Active | Enabled |

Now open a new PR or push a commit to an existing PR. Recent webhook deliveries should show **202**, and the dashboard should receive a recommendation. GitHub's initial ping is intentionally ignored. Check completion can create a newer recommendation; older recommendations remain in history and cannot be approved.

If you skipped Smee, you can still test real PR evidence by connecting as operator and selecting **New review**. Add the forwarding URL later with `--reset`.

## If something fails

| Symptom | Next step |
| --- | --- |
| Python or npm not found | Install Python/Node, then reopen the terminal. |
| First dependency install fails | Check internet access and rerun the same command. |
| Port already in use | Stop the previous server or pass `--port 8001`. |
| GitHub 401/403/404/429 | Check repository access and the API rate limit. Provide a scoped read token for a private repo or if you hit GitHub's public limit. |
| No checks found | Run CI on the chosen PR, then repeat setup. |
| Required CI blocked | Wait for CI; confirm the configured name and producer are correct. |
| Author cannot approve | Use a collaborator-authored PR and an appropriate named reviewer. |
| Webhook 401 | Match GitHub's secret to the generated `webhook_secret`. |
| Webhook not arriving | Keep the launcher running, check forwarding output and GitHub delivery details. |
| UI appears outdated | Run `python start.py --rebuild`. |

Advanced independently managed deployment and optional LLM configuration remain documented in README.md and LLM_AUDIT.md. Those are separate from this simplified sandbox mode.

References: [GitHub local webhook testing](https://docs.github.com/en/webhooks/testing-and-troubleshooting-webhooks/testing-webhooks), [creating webhooks](https://docs.github.com/en/webhooks/using-webhooks/creating-webhooks).
