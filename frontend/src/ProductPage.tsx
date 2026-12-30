import { useState } from 'react';
import {
  ArrowDown,
  ArrowRight,
  ArrowUpRight,
  CheckCircle2,
  Activity,
  Inbox,
  GitCommitHorizontal,
  FileCode2,
  Github,
  GitPullRequest,
  ShieldCheck,
  ShieldAlert,
  XCircle,
} from 'lucide-react';
import FlowArt from './FlowArt';
import { Mark } from './components';
import { checkPassed, requiredResults, type Decision } from './types';
import verification from '../../evaluation/verification.json';
import results from '../../evaluation/results.json';
import reliability from '../../evaluation/reliability-results.json';

type Props = {
  records: Decision[];
  demo: boolean;
  loading: boolean;
  onOpenWorkspace: (view?: 'inbox' | 'evidence' | 'policy', decisionId?: string) => void;
};

const reviewerStatus = { READY: 'Ready', BLOCKED: 'Blocked', REVIEW: 'Needs review' };

function Preview({ records, demo, loading, onOpenWorkspace }: Props) {
  const [tab, setTab] = useState<'review' | 'checks'>('review');
  const sample = records.find((r) => !r.resolution) ?? records[0];
  const visible = records.slice(0, 3);
  if (sample && !visible.includes(sample)) visible[2] = sample;
  const required = sample && requiredResults(sample);
  const checks = sample?.evidence.checks;
  const state = sample?.recommendation.outcome;
  const finding =
    sample?.recommendation.findings.find((f) => f.severity === 'block') ??
    sample?.recommendation.findings[0];
  const StatusIcon = state === 'BLOCKED' ? XCircle : state === 'READY' ? CheckCircle2 : ShieldAlert;
  return (
    <section className="product-preview" aria-label="Workspace preview">
      <div className="preview-heading">
        <Inbox size={18} />
        <strong>Review inbox</strong>
        <span className="preview-total">{loading ? '…' : records.length}</span>
        <span className="preview-mode">
          <span className={demo ? 'status-light online' : 'status-light'} />
          {demo ? 'Local demo' : 'Workspace preview'}
        </span>
        <button
          aria-label="Explore the interactive workspace"
          title="Explore the interactive workspace"
          onClick={() => onOpenWorkspace()}
        >
          <ArrowUpRight size={16} />
        </button>
      </div>
      <div className="preview-app">
        <div className="preview-queue">
          <div className="preview-requests">
            {visible.map((r) => (
              <button
                key={r.id}
                className={r.id === sample.id ? 'selected' : ''}
                onClick={() => onOpenWorkspace('inbox', r.id)}
              >
                <span>
                  <GitPullRequest size={14} />#{r.number}
                  <small className={r.resolution ? 'resolved' : r.recommendation.outcome}>
                    {r.resolution ? 'Resolved' : reviewerStatus[r.recommendation.outcome]}
                  </small>
                </span>
                <strong>{r.evidence.title || `Review pull request #${r.number}`}</strong>
                <span className="preview-author">
                  {r.author} · {r.recommendation.changed_files}{' '}
                  {r.recommendation.changed_files === 1 ? 'file' : 'files'}
                </span>
              </button>
            ))}
          </div>
          {!sample && !loading && (
            <button className="preview-link" onClick={() => onOpenWorkspace()}>
              Connect workspace <ArrowUpRight size={14} />
            </button>
          )}
        </div>
        <div className="preview-editor">
          <div className="preview-editor-heading">
            <span>
              <Github size={15} />
              {sample?.repository || 'Review inbox'}
              {sample && <b>#{sample.number}</b>}
            </span>
            {sample && (
              <code className="preview-commit" title={sample.head_sha}>
                <GitCommitHorizontal size={16} />
                {sample.head_sha.slice(0, 7)}
              </code>
            )}
          </div>
          <h2>
            {sample
              ? sample.evidence.title || `Pull request #${sample.number}`
              : loading
                ? 'Loading pull requests…'
                : 'Open a workspace to see review evidence'}
          </h2>
          <div className="preview-tabs" role="tablist" aria-label="Product preview">
            <button
              id="preview-review"
              role="tab"
              aria-controls="preview-content"
              aria-selected={tab === 'review'}
              onClick={() => setTab('review')}
            >
              <ShieldCheck size={15} /> Recommendation
            </button>
            <button
              id="preview-ci"
              role="tab"
              aria-controls="preview-content"
              aria-selected={tab === 'checks'}
              onClick={() => setTab('checks')}
            >
              <Activity size={15} /> CI evidence
            </button>
          </div>
          <div
            id="preview-content"
            role="tabpanel"
            aria-label={tab === 'review' ? 'Recommendation preview' : 'CI evidence preview'}
          >
            {tab === 'review' ? (
              sample ? (
                <>
                  <div className={`preview-recommendation ${state}`}>
                    <StatusIcon size={25} />
                    <div>
                      <h3>
                        {state === 'READY'
                          ? 'Ready for sign-off'
                          : state === 'BLOCKED'
                            ? 'Approval blocked'
                            : 'Human review needed'}
                      </h3>
                      <p>{finding?.message}</p>
                      {finding?.paths[0] && (
                        <code>
                          <FileCode2 size={13} />
                          {finding.paths[0]}
                        </code>
                      )}
                    </div>
                  </div>
                  <div className="preview-summary">
                    <span>
                      {required
                        ? `${required.filter((r) => r.passed).length}/${required.length} required checks passed`
                        : `${checks.filter((c) => checkPassed(c, sample.head_sha)).length}/${checks.length} checks passed`}
                    </span>
                    <span>
                      {sample.recommendation.changed_lines}{' '}
                      {sample.recommendation.changed_lines === 1 ? 'changed line' : 'changed lines'}
                    </span>
                  </div>
                </>
              ) : (
                <p>
                  {loading
                    ? 'Contacting the review service…'
                    : 'Inspect the commit, changed files and checks before a reviewer signs off.'}
                </p>
              )
            ) : (
              <div className="preview-checks">
                {checks?.length ? (
                  checks.map((c, i) => (
                    <div key={i}>
                      {checkPassed(c, sample.head_sha) ? (
                        <CheckCircle2 size={18} />
                      ) : (
                        <XCircle size={18} />
                      )}
                      <span>
                        {c.name}
                        <small>
                          GitHub app {c.app_id} · commit {c.head_sha.slice(0, 7)}
                        </small>
                      </span>
                      <code>
                        {c.head_sha !== sample.head_sha
                          ? 'stale'
                          : c.status === 'completed'
                            ? c.conclusion || c.status
                            : c.status}
                      </code>
                    </div>
                  ))
                ) : (
                  <p>
                    {sample
                      ? 'No checks recorded for this commit.'
                      : 'Open the workspace to inspect its check evidence.'}
                  </p>
                )}
              </div>
            )}
          </div>
        </div>
        <div className="preview-bottom">
          <span>
            <ShieldCheck size={16} />
            {demo ? 'Sample pull requests · No GitHub account required' : 'Read-only preview'}
          </span>
          <button
            className="product-button pale"
            onClick={() => onOpenWorkspace('inbox', sample?.id)}
          >
            Review the change <ArrowRight size={14} />
          </button>
        </div>
      </div>
    </section>
  );
}

function Workflow() {
  return (
    <section className="product-workflow" id="workflow">
      <h2>How ApprovalFlow works</h2>
      <div className="workflow-steps">
        <article>
          <span className="workflow-icon">
            <GitPullRequest size={23} />
          </span>
          <div>
            <h3>Collect evidence</h3>
            <p>Read the changed files and CI results for the exact commit under review.</p>
          </div>
        </article>
        <article>
          <span className="workflow-icon">
            <ShieldAlert size={23} />
          </span>
          <div>
            <h3>Explain the risk</h3>
            <p>
              Flag sensitive paths, missing test updates and failed checks. Inspect the diff behind
              each finding.
            </p>
          </div>
        </article>
        <article>
          <span className="workflow-icon">
            <CheckCircle2 size={23} />
          </span>
          <div>
            <h3>Record the decision</h3>
            <p>
              A reviewer signs off or rejects with a reason. ApprovalFlow checks for changes before
              accepting sign-off.
            </p>
          </div>
        </article>
      </div>
    </section>
  );
}

export default function ProductPage(props: Props) {
  const { demo, onOpenWorkspace } = props;
  return (
    <div className="product-site" id="overview">
      <header className="product-header">
        <div className="landing-width">
          <a href="#overview" className="product-brand" aria-label="ApprovalFlow home">
            <Mark />
            <strong>ApprovalFlow</strong>
          </a>
          <nav aria-label="Product navigation">
            <a href="#workflow">Workflow</a>
            <a href="#results">Results</a>
            <button onClick={() => onOpenWorkspace('policy')}>
              Review policy <ArrowUpRight size={13} />
            </button>
          </nav>
          <button className="product-button pale nav-cta" onClick={() => onOpenWorkspace()}>
            Open workspace <ArrowUpRight size={16} />
          </button>
        </div>
      </header>
      <main className="product-main">
        <div className="product-hero">
          <FlowArt />
          <div className="landing-width hero-layout">
            <section className="hero-copy">
              <div className="product-kicker">
                <Github size={16} /> GitHub pull request reviews
              </div>
              <h1>
                Your next merge.
                <br />
                <span>A clearer decision.</span>
              </h1>
              <p>
                See what changed, catch failing checks, and review sensitive code before you approve
                a pull request.
              </p>
              <div className="hero-buttons">
                <button className="product-button" onClick={() => onOpenWorkspace()}>
                  Open review workspace <ArrowRight size={18} />
                </button>
                <a href="#workflow">
                  How it works <ArrowDown size={16} />
                </a>
              </div>
            </section>
            <Preview {...props} />
          </div>
        </div>
        <div className="landing-width">
          <Workflow />
          <section id="results" className="product-results">
            <h2>Measured results</h2>
            <div className="product-stat-grid">
              <article>
                <strong>
                  {verification.suites.sqlite.tests}
                  <span> / {verification.suites.postgres.tests}</span>
                </strong>
                <h3>Backend tests recorded</h3>
                <p>SQLite and PostgreSQL suites, respectively.</p>
              </article>
              <article>
                <strong>
                  {results.matching_expected}
                  <span>/{results.cases}</span>
                </strong>
                <h3>Expected policy outcomes</h3>
                <p>Hand-authored synthetic review scenarios.</p>
              </article>
              <article>
                <strong>
                  {reliability.approval_races}
                  <span> × {reliability.reviewers_per_race}</span>
                </strong>
                <h3>Approval race attempts</h3>
                <p>
                  {reliability.successful_resolutions} of {reliability.approval_races} races
                  recorded one decision.
                </p>
              </article>
            </div>
            <div className="results-bottom">
              <p>
                These local experiments measure policy behavior and concurrency. Production impact
                and live GitHub publication remain unverified.
              </p>
              <button className="product-button pale" onClick={() => onOpenWorkspace('evidence')}>
                Inspect the full results <ArrowUpRight size={16} />
              </button>
            </div>
          </section>
          <section className="product-final">
            <p>
              {demo
                ? 'Explore sample pull requests locally. Demo mode never contacts GitHub.'
                : 'Connect with your configured reviewer or operator token.'}
            </p>
            <button className="product-button" onClick={() => onOpenWorkspace()}>
              Try the review workspace <ArrowRight size={16} />
            </button>
          </section>
        </div>
      </main>
      <footer className="product-footer">
        <div className="landing-width">
          <span>
            <Mark small />
            <strong>ApprovalFlow</strong>
          </span>
          <span>Python · FastAPI · PostgreSQL · React · TypeScript</span>
          <a href="#overview">Back to top ↑</a>
        </div>
      </footer>
    </div>
  );
}
