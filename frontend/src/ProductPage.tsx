import { useState } from 'react';
import {
  ArrowDown,
  ArrowRight,
  ArrowUpRight,
  CheckCircle2,
  ChevronRight,
  FileCode2,
  GitBranch,
  GitPullRequest,
  ShieldCheck,
  ShieldAlert,
  XCircle,
} from 'lucide-react';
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

function Wallpaper() {
  return (
    <svg
      viewBox="0 0 1500 650"
      preserveAspectRatio="none"
      className="desktop-art"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id="flow-wave" x2=".85" y2=".3">
          <stop stopColor="#0079d8" stopOpacity=".1" />
          <stop offset=".35" stopColor="#12bffd" stopOpacity=".8" />
          <stop offset=".76" stopColor="#005bc5" stopOpacity=".66" />
          <stop offset="1" stopColor="#043d99" stopOpacity=".35" />
        </linearGradient>
        <linearGradient id="flow-surf" x1="0" y1="1" x2=".5" y2=".1">
          <stop stopColor="#a1ed12" />
          <stop offset=".17" stopColor="#3aba68" stopOpacity=".77" />
          <stop offset=".36" stopColor="#57fced" stopOpacity=".42" />
          <stop offset="1" stopColor="#b9ffff" stopOpacity="0" />
        </linearGradient>
        <linearGradient id="flow-grass" x2=".85" y2=".1">
          <stop stopColor="#3da02c" />
          <stop offset=".32" stopColor="#b5ea12" />
          <stop offset=".77" stopColor="#eaff90" stopOpacity=".7" />
          <stop offset="1" stopColor="#f7ffee" stopOpacity="0" />
        </linearGradient>
        <linearGradient id="flow-sheen" x2="1" y2="0">
          <stop stopColor="#fff" stopOpacity="0" />
          <stop offset=".36" stopColor="white" />
          <stop offset=".79" stopColor="#b7ffff" stopOpacity=".36" />
          <stop offset="1" stopColor="#fff" stopOpacity=".15" />
        </linearGradient>
        <radialGradient id="flow-flare">
          <stop stopColor="white" />
          <stop offset=".22" stopColor="#e7ffff" stopOpacity=".62" />
          <stop offset="1" stopColor="#c3ffff" stopOpacity="0" />
        </radialGradient>
        <g id="flow-spark">
          <circle r="13" fill="url(#flow-flare)" />
          <path fill="white" d="M-12 0 Q0 0 0-15 Q0 0 12 0 Q0 0 0 15 Q0 0-12 0" />
        </g>
      </defs>
      <path fill="url(#flow-wave)" d="M-40 564C450 813 985 310 1540 165V680H-40Z" />
      <path fill="url(#flow-surf)" d="M-30 470C342 815 846 355 1530 183V680H-30Z" />
      <path fill="url(#flow-wave)" d="M-80 656C560 439 926 858 1555 199V680H-80Z" />
      <path fill="#006ac0" opacity=".28" d="M510 676C860 604 1377 695 1520 184V676Z" />
      <path
        fill="url(#flow-surf)"
        d="M-80 560C425 775 1320 184 1510 10C1244 328 431 625 98 677H-80Z"
      />
      <path fill="url(#flow-grass)" d="M-60 531Q133 671 633 553Q133 746 -60 638Z" />
      <g fill="none" stroke="url(#flow-sheen)">
        <path strokeWidth="2" d="M-80 627C420 688 688 552 1046 293S1476 26 1580-9" />
        <path strokeWidth="1.4" d="M-80 508Q222 722 798 485T1540-92" />
        <path d="M-60 531Q458 836 1082 323T1648 46" />
        <path d="M28 637C555 334 1024 378 1515 657" />
        <path opacity=".62" strokeWidth="5" d="M-12 661C421 606 926 672 1514 204" />
        <path opacity=".9" d="M150 662C661 522 1374 704 1511 161" />
      </g>
      <ellipse
        cx="481"
        cy="602"
        rx="227"
        ry="38"
        fill="url(#flow-flare)"
        transform="rotate(-15 481 602)"
      />
      <path fill="#eefbfc" opacity=".14" d="M790-20Q1155 110 1530 45V-20Z" />
      <path fill="none" stroke="url(#flow-sheen)" d="M450-20Q1100 163 1570 24" />
      <g fill="url(#flow-grass)" stroke="#f6ffb4" strokeWidth=".7">
        <path d="M65 587Q23 599 3 525Q46 540 65 587Z" />
        <path d="M133 606Q82 579 96 544Q122 555 133 606Z" />
        <path d="M183 600Q186 557 237 541Q229 593 183 600Z" />
        <path d="M262 618Q285 581 361 563Q320 603 262 618Z" />
      </g>
      <path
        fill="none"
        stroke="#ffffda"
        strokeWidth="1.4"
        opacity=".9"
        d="M0 540Q111 656 312 592M158 607Q194 577 212 565M139 608L112 572"
      />
      <use href="#flow-spark" x="478" y="601" />
      <use href="#flow-spark" x="1324" y="42" />
      <use href="#flow-spark" x="662" y="158" />
      <use href="#flow-spark" x="119" y="544" />
      <use href="#flow-spark" x="1416" y="415" />
      <g fill="#fff" opacity=".8">
        <circle cx="420" cy="576" r="3.4" />
        <circle cx="320" cy="568" r="1.8" />
        <circle cx="543" cy="620" r="3" />
        <circle cx="562" cy="593" r="1.6" />
        <circle cx="1449" cy="390" r="3" />
        <circle cx="1467" cy="368" r="1.6" />
      </g>
    </svg>
  );
}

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
      <div className="preview-chrome">
        <Mark small />
        <span>ApprovalFlow</span>
        <ChevronRight size={13} />
        <span>Workspace preview</span>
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
          <div className="preview-queue-heading">
            Pull requests<span>{loading ? '…' : records.length}</span>
          </div>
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
            <span>{sample?.repository || 'Review inbox'}</span>
            {sample && (
              <code className="preview-commit" title={sample.head_sha}>
                <GitBranch size={13} />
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
              Recommendation
            </button>
            <button
              id="preview-ci"
              role="tab"
              aria-controls="preview-content"
              aria-selected={tab === 'checks'}
              onClick={() => setTab('checks')}
            >
              CI evidence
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
            {demo ? 'Demo · Sample pull requests' : 'Read-only preview'}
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
            <GitPullRequest size={30} />
          </span>
          <div>
            <h3>Collect evidence</h3>
            <p>Read the changed files and CI results for the exact commit under review.</p>
          </div>
        </article>
        <article>
          <span className="workflow-icon">
            <ShieldAlert size={30} />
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
            <CheckCircle2 size={30} />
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
  const { demo, loading, onOpenWorkspace } = props;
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
            Open workspace <ArrowUpRight size={15} />
          </button>
        </div>
      </header>
      <main className="product-main">
        <div className="product-desktop">
          <Wallpaper />
          <div className="landing-width hero-layout">
            <section className="hero-copy">
              <div className="product-kicker">
                <GitPullRequest size={18} /> GitHub pull request reviews
              </div>
              <h1>
                Your next merge.
                <br />
                <span>A clearer decision.</span>
              </h1>
              <p>See what changed, which checks passed and what still needs a human review.</p>
              <div className="hero-buttons">
                <button className="product-button" onClick={() => onOpenWorkspace()}>
                  Open review workspace <ArrowRight size={18} />
                </button>
                <a href="#workflow">
                  See how it works <ArrowDown size={14} />
                </a>
              </div>
              <div className="hero-footnote">
                <span className={demo ? 'status-light online' : 'status-light'} />
                {loading
                  ? 'Connecting to the review service…'
                  : demo
                    ? 'Local demo. No GitHub account required.'
                    : 'Connect using your workspace token.'}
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
