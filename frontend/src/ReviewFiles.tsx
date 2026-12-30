import { useEffect, useId, useRef, useState } from 'react';
import { ChevronRight, ExternalLink } from 'lucide-react';
import { api, ApiError, type Decision } from './types';
import './ReviewFiles.css';

type Props = {
  decision: Decision;
  token: string;
  demo: boolean;
  focusPath?: string;
  previewEnabled?: boolean;
};

type Patch = { filename: string; patch: string | null; complete: boolean; withheld: boolean };
type Preview = Map<string, Patch> | 'loading' | 'stale' | 'error';

function UnifiedDiff({ patch, name }: { patch: string; name: string }) {
  const [limit, setLimit] = useState(300);
  const lines = patch.split('\n');
  let before: number | undefined;
  let after: number | undefined;
  return (
    <>
      <pre className="rf-diff" tabIndex={0} aria-label={`Diff for ${name}`}>
        <code>
          {lines.slice(0, limit).map((line, i) => {
            const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
            if (hunk) {
              before = Number(hunk[1]);
              after = Number(hunk[2]);
            }
            const added = line.startsWith('+');
            const removed = line.startsWith('-');
            const context = line.startsWith(' ');
            const kind = hunk ? 'header' : added ? 'add' : removed ? 'remove' : 'context';
            return (
              <span className={`rf-line rf-${kind}`} key={i}>
                <span aria-hidden="true">
                  {(removed || context) && before !== undefined ? before++ : ''}
                </span>
                <span aria-hidden="true">
                  {(added || context) && after !== undefined ? after++ : ''}
                </span>
                <span>{line}</span>
              </span>
            );
          })}
        </code>
      </pre>
      {lines.length > limit && (
        <button type="button" className="rf-action" onClick={() => setLimit(limit + 300)}>
          Show more lines ({lines.length - limit} remaining)
        </button>
      )}
    </>
  );
}

function FilePatch({
  preview,
  name,
  retry,
}: {
  preview: Preview;
  name: string;
  retry: () => void;
}) {
  if (preview === 'loading') return <p role="status">Loading changes…</p>;
  if (preview === 'stale')
    return (
      <p role="alert">The evidence has changed. Use Recheck PR to inspect the latest changes.</p>
    );
  if (preview === 'error')
    return (
      <p role="alert">
        Could not load the diff.{' '}
        <button type="button" className="rf-action" onClick={retry}>
          Try again
        </button>
      </p>
    );
  const file = preview.get(name);
  if (file?.withheld) return <p role="status">Patch withheld to protect sensitive content.</p>;
  if (!file?.patch) return <p>No text diff is available for this file.</p>;
  return (
    <>
      {!file.complete && (
        <p className="rf-warning" role="status">
          Partial diff. Some changes are missing.
        </p>
      )}
      <UnifiedDiff patch={file.patch} name={name} />
    </>
  );
}

export default function ReviewFiles(props: Props) {
  // Never carry source text into another review, account or access mode.
  return (
    <FileList
      key={`${props.decision.id}:${props.previewEnabled !== false}:${props.token}`}
      {...props}
    />
  );
}

function FileList({ decision, token, demo, focusPath, previewEnabled = true }: Props) {
  const { files } = decision.evidence;
  const target =
    files.find((f) => f.filename === focusPath) ??
    (focusPath ? files.find((f) => f.previous_filename === focusPath) : undefined);
  const focused = useRef<HTMLButtonElement>(null);
  const [expanded, setExpanded] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  const [preview, setPreview] = useState<Preview>('loading');
  const id = useId();
  const repo = `https://github.com/${decision.repository}`;
  const { head_sha: head, base_sha: base } = decision;

  useEffect(() => {
    if (target) {
      setExpanded(target.filename);
      focused.current?.focus({ preventScroll: true });
      focused.current?.scrollIntoView?.({ block: 'center' });
    }
  }, [target?.filename]);

  // The API validates and returns the entire snapshot, so reuse it across files.
  const requested = previewEnabled && !!expanded;
  useEffect(() => {
    if (requested) setAttempt((n) => n || 1);
  }, [requested]);
  useEffect(() => {
    if (!attempt) return;
    const controller = new AbortController();
    const { signal } = controller;
    setPreview('loading');
    api<{ files: Patch[] }>(`/decisions/${decision.id}/patches`, token, {
      signal,
      cache: 'no-store',
    })
      .then(({ files }) => {
        if (!signal.aborted) setPreview(new Map(files.map((file) => [file.filename, file])));
      })
      .catch((error) => {
        if (!signal.aborted)
          setPreview(error instanceof ApiError && error.status === 409 ? 'stale' : 'error');
      });
    return () => controller.abort();
  }, [attempt, decision.id, token]);

  return (
    <section className="review-files" aria-label="Changed files">
      <div className="rf-heading">
        <h3>Changed files</h3>
        {!demo && (
          <a href={`${repo}/compare/${base}...${head}`} target="_blank" rel="noreferrer">
            Pinned diff on GitHub <ExternalLink size={13} />
          </a>
        )}
      </div>
      <p>
        {!previewEnabled
          ? 'Open the pinned diff on GitHub to inspect the code.'
          : demo
            ? 'Expand a file to inspect the sample changes.'
            : 'Expand a file to load the diff. Source code stays out of the saved review.'}
      </p>
      {!files.length && <p>No changed files were available for this review.</p>}
      {files.map((file, i) => {
        const { filename, previous_filename: previous, status } = file;
        const removed = status === 'removed' || status === 'deleted';
        const open = expanded === filename;
        const findings = decision.recommendation.findings.filter(
          (f) => f.paths.includes(filename) || (previous && f.paths.includes(previous)),
        );
        const source = (sha: string, path: string) =>
          `${repo}/blob/${sha}/${path.split('/').map(encodeURIComponent).join('/')}`;
        return (
          <div className="rf-file" key={filename}>
            <button
              type="button"
              className="rf-toggle"
              ref={file === target ? focused : undefined}
              aria-expanded={open}
              aria-controls={`${id}-file-${i}`}
              onClick={() => setExpanded(open ? undefined : filename)}
            >
              <ChevronRight size={16} />
              <span>
                <code>{filename}</code>
                <small>
                  {previous ? `Renamed from ${previous}` : status}
                  {findings.length
                    ? ` · ${findings.length} ${findings.length === 1 ? 'finding' : 'findings'}`
                    : ''}
                </small>
              </span>
              <span className="rf-counts">
                +{file.additions} <span>−{file.deletions}</span>
              </span>
            </button>
            <div id={`${id}-file-${i}`} hidden={!open} className="rf-detail">
              {open && (
                <>
                  {findings.map((f) => (
                    <p key={f.code} className="rf-warning">
                      <strong>{f.severity === 'block' ? 'Blocker' : 'Review'}</strong> {f.message}
                    </p>
                  ))}
                  {!demo && (
                    <div className="rf-links">
                      {!removed && (
                        <a href={source(head, filename)} target="_blank" rel="noreferrer">
                          File at {head.slice(0, 7)} <ExternalLink size={12} />
                        </a>
                      )}
                      {(previous || removed) && (
                        <a
                          href={source(base, previous || filename)}
                          target="_blank"
                          rel="noreferrer"
                        >
                          Original at {base.slice(0, 7)} <ExternalLink size={12} />
                        </a>
                      )}
                    </div>
                  )}
                  {previewEnabled && (
                    <FilePatch
                      preview={preview}
                      name={filename}
                      retry={() => setAttempt(attempt + 1)}
                    />
                  )}
                </>
              )}
            </div>
          </div>
        );
      })}
    </section>
  );
}
