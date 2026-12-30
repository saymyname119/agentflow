import argparse
import json
import logging
import time
from functools import partial
from pathlib import Path

from .models import Policy, Snapshot
from .policy import evaluate


def main():
    parser = argparse.ArgumentParser(description="ApprovalFlow PR triage")
    commands = parser.add_subparsers(dest="command", required=True)
    demo = commands.add_parser("evaluate", help="Evaluate a local snapshot without credentials")
    demo.add_argument("snapshot")
    demo.add_argument("--policy", default="policy.json")
    commands.add_parser("serve")
    local_demo = commands.add_parser("demo", help="Start the isolated fixture-backed web demo without credentials")
    local_demo.add_argument("--port", type=int, default=8000)
    sandbox = commands.add_parser("sandbox", help="Guided GitHub setup with an integrated worker and webhook forwarding")
    sandbox.add_argument("--port", type=int, default=8000)
    sandbox.add_argument("--reset", action="store_true")
    worker = commands.add_parser("worker")
    worker.add_argument("--once", action="store_true")
    args = parser.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    if args.command == "evaluate":
        snapshot = Snapshot.model_validate_json(Path(args.snapshot).read_text())
        policy = Policy.model_validate_json(Path(args.policy).read_text())
        print(evaluate(snapshot, policy).model_dump_json(indent=2))
    elif args.command == "serve":
        import uvicorn
        uvicorn.run("approvalflow.api:create_app", factory=True, host="0.0.0.0", port=8000)
    elif args.command == "demo":
        import uvicorn
        uvicorn.run("approvalflow.demo:create_demo_app", factory=True, host="127.0.0.1", port=args.port)
    elif args.command == "sandbox":
        from .sandbox import launch
        launch(args.port, args.reset)
    else:
        from .config import Settings
        from .github import GitHub
        from .service import process_one
        from .storage import Store
        settings = Settings.load()
        store, github = Store(settings.database_url), GitHub(settings.github_token)
        advisory_github = None
        publish_advisory = None
        if settings.github_advisory_app_id is not None:
            advisory_github = GitHub(settings.github_advisory_token, timeout=5)
            publish_advisory = partial(advisory_github.publish_advisory, app_id=settings.github_advisory_app_id,
                                       dashboard_url=settings.dashboard_url)
        try:
            while True:
                processed = process_one(store, github, settings.policy, publish_advisory)
                if args.once:
                    break
                if not processed:
                    time.sleep(1)
        except KeyboardInterrupt:
            pass
        finally:
            if advisory_github is not None:
                advisory_github.client.close()
            github.client.close()
            store.engine.dispose()


if __name__ == "__main__":
    main()
