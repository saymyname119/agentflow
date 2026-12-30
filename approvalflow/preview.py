"""Bounded, transient diff previews for reviewers with source access."""
from pathlib import PurePosixPath

from .patches import patch_is_complete
from .policy import SECRET


def preview_files(snapshot):
    remaining = 1_000_000
    for file in snapshot.files:
        names = [PurePosixPath(p).name.lower() for p in (file.filename, file.previous_filename) if p]
        patch = file.patch
        # Also inspect removed/context lines. They can expose a credential being removed.
        withheld = any(n.startswith(".env") or n.endswith((".pem", ".key", ".p12", ".pfx"))
                       for n in names) or bool(SECRET.search(patch or ""))
        size = len((patch or "").encode("utf-8"))
        if withheld or size > min(remaining, 128_000):
            patch = None
        else:
            remaining -= size
        yield {"filename": file.filename, "patch": patch, "withheld": withheld,
               "complete": bool(patch and file.patch_complete and patch_is_complete(file)
                                and "... diff too large ..." not in patch)}
