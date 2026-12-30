import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  Activity,
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  FolderOpen,
  UserRound,
  BarChart3,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  GitPullRequest,
  HelpCircle,
  Inbox,
  KeyRound,
  Loader2,
  LogOut,
  Menu,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  TriangleAlert,
  X,
} from 'lucide-react';
import {
  api,
  ApiError,
  latestDecisions,
  relativeTime,
  type AppConfig,
  type Decision,
  type DemoChange,
  type Session,
} from './types';
import { Badge, Mark, ModalFrame } from './components';
import { PolicyPage, EvidencePage } from './pages';
import ReviewPanel from './ReviewPanel';
import RiskChecklist from './RiskChecklist';
import ProductPage from './ProductPage';

type View = 'inbox' | 'history' | 'policy' | 'evidence';
type Modal = 'connect' | 'queue' | 'approve' | 'reject' | 'publish' | 'guide' | null;

function linkedReviewId() {
  const [route, query] = window.location.hash.split('?');
  const id = new URLSearchParams(query).get('review');
  return route === '#/workspace' && id && /^[0-9a-f]{32}$/.test(id) ? id : null;
}

function decisionsPath(linked = linkedReviewId()) {
  return linked ? `/decisions?include=${linked}` : '/decisions';
}

export default function App() {
  const [productPage, setProductPage] = useState(!window.location.hash.startsWith('#/workspace'));
  useEffect(() => {
    document.title = productPage
      ? 'ApprovalFlow — Evidence-first code reviews'
      : 'ApprovalFlow — Review workspace';
  }, [productPage]);
  useEffect(() => {
    const updateRoute = () => setProductPage(!window.location.hash.startsWith('#/workspace'));
    window.addEventListener('hashchange', updateRoute);
    return () => window.removeEventListener('hashchange', updateRoute);
  }, []);
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [token, setToken] = useState('');
  const [records, setRecords] = useState<Decision[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<Decision | null>(null);
  const [epoch, setEpoch] = useState(0);
  const [view, setView] = useState<View>('inbox');
  const [filter, setFilter] = useState('all');
  const [query, setQuery] = useState('');
  const [repoFilter, setRepoFilter] = useState('all');
  const [tab, setTab] = useState('overview');
  const [modal, setModal] = useState<Modal>(null);
  const [menu, setMenu] = useState(false);
  const [busy, setBusy] = useState(false);
  const [booting, setBooting] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [credential, setCredential] = useState('');
  const [reason, setReason] = useState('');
  const [acknowledged, setAcknowledged] = useState<string[]>([]);
  const [newRepo, setNewRepo] = useState('');
  const [prNumber, setPrNumber] = useState('');
  const [job, setJob] = useState<{ id: string; status: string } | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [now, setNow] = useState(() => Date.now() / 1000);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now() / 1000), 15000);
    return () => clearInterval(timer);
  }, []);
  const searchRef = useRef<HTMLInputElement>(null);
  const closeModal = useCallback(() => {
    if (!busy) {
      setModal(null);
      setReason('');
    }
  }, [busy]);

  const selectInitialReview = useCallback((rows: Decision[], linked: string | null) => {
    if (linked && rows.some((row) => row.id === linked)) {
      setView('history');
      setFilter('all');
      setQuery('');
      setRepoFilter('all');
      setTab('overview');
      setSelected(linked);
      return;
    }
    if (linked) setError('The linked review is unavailable.');
    setSelected(latestDecisions(rows).find((d) => !d.resolution)?.id || rows[0]?.id || null);
  }, []);

  const connect = useCallback(
    async (newToken: string) => {
      setBusy(true);
      setError('');
      try {
        const linked = linkedReviewId();
        const [who, rows] = await Promise.all([
          api<Session>('/session', newToken),
          api<Decision[]>(decisionsPath(linked), newToken),
        ]);
        setToken(newToken);
        setSession(who);
        setRecords(rows);
        selectInitialReview(rows, linked);
        setNewRepo(who.repositories[0] || '');
        setPrNumber('');
        setCredential('');
        setModal(null);
        setDetail(null);
        setEpoch((e) => e + 1);
      } catch (e) {
        setError(message(e));
      } finally {
        setBusy(false);
      }
    },
    [selectInitialReview],
  );

  useEffect(() => {
    const controller = new AbortController();
    (async () => {
      try {
        const cfg = await api<AppConfig>('/app-config', '', { signal: controller.signal });
        if (controller.signal.aborted) return;
        setConfig(cfg);
        if (cfg.demo_tokens) {
          const t = cfg.demo_tokens.reviewer;
          const linked = linkedReviewId();
          const [who, rows] = await Promise.all([
            api<Session>('/session', t, { signal: controller.signal }),
            api<Decision[]>(decisionsPath(linked), t, { signal: controller.signal }),
          ]);
          if (controller.signal.aborted) return;
          setToken(t);
          setSession(who);
          setRecords(rows);
          selectInitialReview(rows, linked);
          setNewRepo(who.repositories[0]);
        } else setModal('connect');
      } catch (e) {
        if (!controller.signal.aborted)
          setError(
            'Could not reach the service. Check that the ApprovalFlow API is running, then reload.',
          );
      } finally {
        if (!controller.signal.aborted) setBooting(false);
      }
    })();
    return () => controller.abort();
  }, [selectInitialReview]);

  const refresh = useCallback(async () => {
    if (!token) return;
    setRefreshing(true);
    setError('');
    try {
      const rows = await api<Decision[]>(decisionsPath(), token);
      setRecords(rows);
      setSelected((prev) => (rows.some((d) => d.id === prev) ? prev : rows[0]?.id || null));
      setEpoch((e) => e + 1);
    } catch (e) {
      setError(message(e));
    } finally {
      setRefreshing(false);
    }
  }, [token]);

  useEffect(() => {
    setDetail(null);
    if (!selected || !token) return;
    const controller = new AbortController();
    api<Decision>(`/decisions/${selected}`, token, { signal: controller.signal })
      .then((d) => {
        if (!controller.signal.aborted) setDetail(d);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(message(e));
      });
    return () => controller.abort();
  }, [selected, token, epoch]);

  useEffect(() => {
    if (!job?.id || !token) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let polls = 0;
    const poll = async () => {
      try {
        const data = await api<{ status: string; decision_id: string | null; error?: string }>(
          `/jobs/${job.id}`,
          token,
          { signal: controller.signal },
        );
        if (controller.signal.aborted) return;
        if (data.status === 'done') {
          await refresh();
          if (!controller.signal.aborted && data.decision_id) {
            setSelected(data.decision_id);
            setView('inbox');
            setFilter('all');
            setQuery('');
            setRepoFilter('all');
            setTab('overview');
            setNotice('Fresh evidence is ready. Open the recommendation below.');
            setJob(null);
          }
          return;
        }
        if (data.status === 'dead') {
          setJob(null);
          setError(
            'The worker stopped retrying this review. Check the repository and connection, then queue it again.',
          );
          return;
        }
        setJob({ id: job.id, status: data.status });
        if (++polls >= 60) {
          setJob(null);
          setNotice(
            `Review ${job.id.slice(0, 8)} is still processing. Refresh the inbox to check for its recommendation.`,
          );
          return;
        }
        timer = setTimeout(poll, 1000);
      } catch (e) {
        if (!controller.signal.aborted) {
          setJob(null);
          setError(message(e));
        }
      }
    };
    void poll();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [job?.id, token, refresh]);

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'k') {
        e.preventDefault();
        setView('inbox');
        setTimeout(() => searchRef.current?.focus(), 0);
      }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);

  const action = async (e: FormEvent) => {
    e.preventDefault();
    if (!detail || detail.id !== selected || busy || job) return;
    setBusy(true);
    setError('');
    try {
      if (modal === 'publish')
        await api(`/decisions/${detail.id}/publish`, token, { method: 'POST' });
      else
        await api(`/decisions/${detail.id}/resolve`, token, {
          method: 'POST',
          body: JSON.stringify({
            action: modal,
            expected_revision: detail.revision,
            reason: reason.trim(),
            acknowledged_findings:
              modal === 'approve' && acknowledged.length ? acknowledged : undefined,
            expected_audit_id: detail.llm_audit?.id,
          }),
        });
      setModal(null);
      setReason('');
      setNotice(
        modal === 'publish'
          ? 'The approved review was published to GitHub.'
          : `Review ${modal === 'approve' ? 'approved' : 'rejected'}. Your decision and reason are recorded.`,
      );
      await refresh();
    } catch (e) {
      setError(message(e));
      if (e instanceof ApiError && e.status === 409) {
        setModal(null);
        await refresh();
        setError(message(e));
      }
    } finally {
      setBusy(false);
    }
  };

  const recheck = async (change?: DemoChange) => {
    if (!detail || detail.id !== selected || busy || job || refreshing) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const path = change ? 'demo-check' : 'recheck';
      const result = await api<{ job_id: string }>(`/decisions/${detail.id}/${path}`, token, {
        method: 'POST',
        body: change ? JSON.stringify(change) : undefined,
      });
      setJob({ id: result.job_id, status: 'queued' });
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) await refresh();
      setError(message(error));
    } finally {
      setBusy(false);
    }
  };

  const enqueue = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const result = await api<{ job_id: string }>('/reviews', token, {
        method: 'POST',
        body: JSON.stringify({ repository: newRepo, number: Number(prNumber) }),
      });
      setJob({ id: result.job_id, status: 'queued' });
      setPrNumber('');
      setModal(null);
      setNotice('Review queued. We’re gathering fresh evidence.');
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };
  const disconnect = () => {
    setToken('');
    setSession(null);
    setRecords([]);
    setDetail(null);
    setSelected(null);
    setModal('connect');
    setMenu(false);
    setJob(null);
    setNotice('');
  };
  const choose = (d: Decision) => {
    if (!busy) {
      setSelected(d.id);
      setTab('overview');
    }
  };
  const navigate = (next: View) => {
    setView(next);
    setMenu(false);
    setTab('overview');
    setFilter('all');
    setQuery('');
  };
  const latest = latestDecisions(records);
  const pending = latest.filter((d) => !d.resolution);
  const browsing = view === 'inbox' || view === 'history';
  const title = {
    inbox: 'Review inbox',
    history: 'Decision history',
    policy: 'Review policy',
    evidence: 'Measured results',
  }[view];
  const candidates = (view === 'history' ? records : latest).filter(
    (d) =>
      (repoFilter === 'all' || d.repository === repoFilter) &&
      `${d.evidence.title || ''} ${d.repository} ${d.number} ${d.author}`
        .toLowerCase()
        .includes(query.toLowerCase()),
  );
  const matchesFilter = (d: Decision, key: string) =>
    key === 'all' ||
    (key === 'resolved' ? !!d.resolution : !d.resolution && d.recommendation.outcome === key);
  const list = candidates.filter((d) => matchesFilter(d, filter));
  const currentIndex = list.findIndex((d) => d.id === selected);
  const currentItem = useRef<HTMLButtonElement>(null);
  const visibleIds = list.map((d) => d.id).join(',');
  useEffect(() => {
    if (!busy && (view === 'inbox' || view === 'history') && !list.some((d) => d.id === selected))
      setSelected(list[0]?.id || null);
  }, [visibleIds, selected, busy, view]);
  useEffect(() => {
    if (browsing && !productPage) {
      currentItem.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    }
  }, [selected, view, productPage]);
  const selectedRow = records.find((d) => d.id === selected);
  const active = detail?.id === selected ? detail : null;
  const riskFindings =
    modal === 'approve'
      ? (active?.recommendation.findings.filter((f) => f.severity === 'review') ?? [])
      : [];
  const expired = active ? now - active.created_at > 3600 : false;
  const canResolve =
    active &&
    active.is_current !== false &&
    session?.role === 'reviewer' &&
    session.actor.toLowerCase() !== active.author.toLowerCase() &&
    !active.resolution;
  const canPublish =
    active?.is_current !== false &&
    active?.resolution === 'approve' &&
    session?.publication_enabled &&
    active.audit?.some((e) => e.action === 'approve' && e.actor === session.actor);

  if (productPage)
    return (
      <ProductPage
        records={latest}
        demo={!!config?.demo}
        loading={booting}
        onOpenWorkspace={(next = 'inbox', decisionId) => {
          navigate(next);
          if (decisionId) setSelected(decisionId);
          setProductPage(false);
          window.location.hash = '/workspace';
          window.scrollTo(0, 0);
        }}
      />
    );

  return (
    <div className="app-shell">
      <header className="window-head">
        <div className="caption-bar">
          <button
            className="icon-button mobile-menu"
            aria-label="Open navigation"
            aria-expanded={menu}
            onClick={() => setMenu(!menu)}
          >
            <Menu size={20} />
          </button>
          <a className="brand" href="#overview" onClick={() => window.scrollTo(0, 0)}>
            <Mark />
            ApprovalFlow
          </a>
          <span className="caption-page"> — {title}</span>
          <button
            className="profile"
            onClick={() => setModal('connect')}
            aria-label="Connection and account"
          >
            <span className="profile-icon">
              <UserRound size={15} />
            </span>
            <span>{session?.actor || 'Connect workspace'}</span>
            <ChevronDown size={14} />
          </button>
        </div>
        <div className="location-bar">
          {browsing && (
            <div className="review-navigation">
              <button
                type="button"
                title="Previous pull request"
                aria-label="Previous pull request"
                disabled={busy || currentIndex <= 0}
                onClick={() => choose(list[currentIndex - 1])}
              >
                <ArrowLeft size={19} strokeWidth={3} />
              </button>
              <button
                type="button"
                title="Next pull request"
                aria-label="Next pull request"
                disabled={busy || currentIndex < 0 || currentIndex === list.length - 1}
                onClick={() => choose(list[currentIndex + 1])}
              >
                <ArrowRight size={19} strokeWidth={3} />
              </button>
            </div>
          )}
          <div className="breadcrumbs">
            <FolderOpen size={17} />
            <button onClick={() => navigate('inbox')}>Workspace</button>
            <ChevronRight size={12} />
            <h1>{title}</h1>
            {browsing && selectedRow && (
              <>
                <ChevronRight size={12} />
                <span>{selectedRow.repository}</span>
                <ChevronRight size={12} />
                <strong>#{selectedRow.number}</strong>
              </>
            )}
          </div>
          {browsing && (
            <div className="search-box">
              <Search size={15} />
              <input
                ref={searchRef}
                aria-label="Search pull requests"
                placeholder="Search pull requests..."
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              {query ? (
                <button
                  className="icon-button"
                  aria-label="Clear search"
                  onClick={() => setQuery('')}
                >
                  <X size={13} />
                </button>
              ) : (
                <kbd>Ctrl K</kbd>
              )}
            </div>
          )}
        </div>
        <div className="command-bar">
          <div className="heading-actions">
            {session && (
              <button
                className="button secondary refresh-button"
                onClick={refresh}
                disabled={refreshing || busy}
                aria-label="Refresh reviews"
              >
                <RefreshCw size={15} className={refreshing ? 'spin' : ''} />
                <span>Refresh</span>
              </button>
            )}
            <button
              className="button primary"
              onClick={() => {
                setError('');
                setModal(session ? 'queue' : 'connect');
              }}
            >
              <Plus size={16} />
              New review
            </button>
          </div>
          {browsing && (
            <select
              aria-label="Filter by repository"
              value={repoFilter}
              onChange={(e) => setRepoFilter(e.target.value)}
            >
              <option value="all">All repositories</option>
              {session?.repositories.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
          )}
          <span className="command-spacer" />
          <span className="mode-pill">
            {config?.demo ? <Sparkles size={14} /> : <KeyRound size={14} />}
            {config?.demo ? 'Demo workspace' : 'Live workspace'}
          </span>
          <button
            className="icon-button guide-button"
            onClick={() => setModal('guide')}
            aria-label="Open workspace guide"
          >
            <HelpCircle size={19} />
          </button>
        </div>
      </header>
      {menu && <div className="sidebar-scrim" onClick={() => setMenu(false)} />}
      <aside className={`sidebar ${menu ? 'open' : ''}`}>
        <p className="nav-label">Workspace</p>
        <nav aria-label="Main navigation">
          <button className={view === 'inbox' ? 'active' : ''} onClick={() => navigate('inbox')}>
            <Inbox size={18} />
            Review inbox<span className="nav-count">{pending.length}</span>
          </button>
          <button
            className={view === 'history' ? 'active' : ''}
            onClick={() => navigate('history')}
          >
            <Activity size={18} />
            Decision history
          </button>
          <button className={view === 'policy' ? 'active' : ''} onClick={() => navigate('policy')}>
            <ShieldCheck size={18} />
            Review policy
          </button>
        </nav>
        <p className="nav-label secondary-label">Project</p>
        <nav aria-label="Project navigation">
          <button
            className={view === 'evidence' ? 'active' : ''}
            onClick={() => navigate('evidence')}
          >
            <BarChart3 size={18} />
            Measured results
          </button>
          <button
            onClick={() => {
              setMenu(false);
              setModal('guide');
            }}
          >
            <BookOpen size={18} />
            Workspace guide
          </button>
        </nav>

        <div className="access-note">
          <ShieldCheck size={22} />
          <strong>
            {!session
              ? 'Not connected'
              : session.role === 'operator'
                ? 'Operator access'
                : 'Reviewer access'}
          </strong>
          <p>
            {config?.demo
              ? 'Sample pull requests with real review rules. GitHub writes are disabled.'
              : session?.publication_enabled
                ? 'Publishing an approval to GitHub requires a separate confirmation.'
                : 'Decisions are saved locally. GitHub writes are disabled.'}
          </p>
        </div>
      </aside>
      <main className="main-shell">
        {error && (
          <div className="alert error" role="alert">
            <TriangleAlert size={16} />
            <span>{error}</span>
            <button className="icon-button" aria-label="Dismiss error" onClick={() => setError('')}>
              <X size={15} />
            </button>
          </div>
        )}
        {notice && (
          <div className="alert notice" role="status">
            <CheckCircle2 size={16} />
            <span>{notice}</span>
            <button
              className="icon-button"
              aria-label="Dismiss notification"
              onClick={() => setNotice('')}
            >
              <X size={15} />
            </button>
          </div>
        )}
        {job && (
          <div className="job-progress" role="status">
            <Loader2 size={16} className="spin" />
            <strong>Review in progress</strong>
            <span>
              {job.status === 'retry'
                ? 'Retrying evidence collection'
                : 'Gathering pull request and CI evidence'}{' '}
              · {job.id.slice(0, 8)}
            </span>
          </div>
        )}
        {view === 'evidence' ? (
          <EvidencePage />
        ) : view === 'policy' ? (
          <PolicyPage session={session} onConnect={() => setModal('connect')} />
        ) : (
          <>
            <section className="review-workspace" aria-label={title}>
              <div className="filters" role="group" aria-label="Filter reviews">
                {[
                  ['all', 'All reviews'],
                  ['READY', 'Ready'],
                  ['REVIEW', 'Needs review'],
                  ['BLOCKED', 'Blocked'],
                  ['resolved', 'Resolved'],
                ].map(([key, label]) => (
                  <button
                    key={key}
                    className={filter === key ? 'selected' : ''}
                    aria-pressed={filter === key}
                    aria-label={label}
                    onClick={() => setFilter(key)}
                  >
                    <span className={`filter-lamp lamp-${key}`} />
                    {label}
                    <strong>{candidates.filter((d) => matchesFilter(d, key)).length}</strong>
                  </button>
                ))}
              </div>
              <div className="review-split">
                <div className="review-list" aria-label="Pull requests">
                  {booting ? (
                    <div className="list-state">
                      <Loader2 className="spin" size={24} />
                      <h3>Loading your workspace</h3>
                    </div>
                  ) : list.length ? (
                    list.map((d) => (
                      <button
                        className={`review-row ${d.id === selected ? 'selected' : ''}`}
                        key={d.id}
                        ref={d.id === selected ? currentItem : undefined}
                        onClick={() => choose(d)}
                        disabled={busy}
                        aria-label={`Review pull request ${d.number}: ${d.evidence.title || d.repository}`}
                        aria-pressed={d.id === selected}
                      >
                        <div className="row-top">
                          <span
                            className={`pr-icon ${d.resolution ? 'closed' : d.recommendation.outcome.toLowerCase()}`}
                          >
                            <GitPullRequest size={17} />
                          </span>
                          <span className="pr-number">#{d.number}</span>
                          <span className="row-time">{relativeTime(d.created_at)}</span>
                        </div>
                        <h3>
                          {d.evidence.title || `Review changes in ${d.repository.split('/')[1]}`}
                        </h3>
                        <div className="row-meta">
                          <span className={`mini-avatar avatar-${d.author.length % 4}`}>
                            {d.author.slice(0, 1).toUpperCase()}
                          </span>
                          <span>{d.author}</span>
                          <span>·</span>
                          <span>
                            {d.recommendation.changed_files}{' '}
                            {d.recommendation.changed_files === 1 ? 'file' : 'files'}
                          </span>
                        </div>
                        <div className="row-bottom">
                          <Badge outcome={d.recommendation.outcome} resolved={d.resolution} />
                          <span className="repo-short">{d.repository.split('/').at(-1)}</span>
                        </div>
                      </button>
                    ))
                  ) : (
                    <div className="list-state">
                      <Inbox size={27} />
                      <h3>
                        {!session
                          ? 'Connect your workspace'
                          : query || filter !== 'all'
                            ? 'No matching reviews'
                            : 'Your inbox is clear'}
                      </h3>
                      <p>
                        {!session
                          ? 'Use your access token to load review evidence.'
                          : query || filter !== 'all'
                            ? 'Try another search or clear the filters.'
                            : 'Queue a pull request to get an explainable recommendation.'}
                      </p>
                      <button
                        className="button secondary"
                        onClick={() => {
                          if (!session) setModal('connect');
                          else if (query || filter !== 'all') {
                            setQuery('');
                            setFilter('all');
                          } else setModal('queue');
                        }}
                      >
                        {!session
                          ? 'Connect'
                          : query || filter !== 'all'
                            ? 'Clear filters'
                            : 'New review'}
                      </button>
                    </div>
                  )}
                </div>
                <ReviewPanel
                  key={selected}
                  token={token}
                  onRecheck={recheck}
                  onAuditComplete={() => {
                    void refresh();
                  }}
                  active={active}
                  selectedRow={selectedRow}
                  session={session}
                  tab={tab}
                  setTab={setTab}
                  busy={busy || !!job || refreshing}
                  expired={expired}
                  canResolve={!!canResolve}
                  canPublish={!!canPublish}
                  navigate={navigate}
                  onDecision={(action) => {
                    setReason('');
                    setAcknowledged([]);
                    setModal(action);
                  }}
                />
              </div>
            </section>
          </>
        )}
      </main>
      <footer className="status-bar">
        <span className="connection">
          <i className={session ? 'connected' : ''} />
          {session ? 'Service connected' : 'Not connected'}
        </span>
        {browsing && (
          <span>
            {list.length} {list.length === 1 ? 'review' : 'reviews'} shown
          </span>
        )}
        <span className="status-context">
          {session?.policy && <>Policy {session.policy.version}</>}
        </span>
        {config?.demo ? <span>Sample data · Local decisions only</span> : <span>ApprovalFlow</span>}
      </footer>
      {modal === 'connect' && (
        <ModalFrame
          title={session ? 'Workspace connection' : 'Connect your workspace'}
          subtitle="Your token stays in memory for this tab. It is never saved to browser storage."
          onClose={closeModal}
        >
          {session && (
            <div className="connected-account">
              <span className="avatar purple">{session.actor.slice(0, 1).toUpperCase()}</span>
              <div>
                <strong>{session.actor}</strong>
                <small>
                  {session.role} · {session.demo ? 'Isolated demo' : 'Live service'}
                </small>
              </div>
              <button
                className="icon-button"
                aria-label="Disconnect workspace"
                onClick={disconnect}
              >
                <LogOut size={16} />
              </button>
            </div>
          )}
          {config?.demo_tokens && (
            <div className="demo-roles">
              <p className="field-label">EXPLORE THE DEMO</p>
              <button
                className="button secondary"
                disabled={busy}
                onClick={() => connect(config.demo_tokens!.reviewer)}
              >
                <ShieldCheck size={16} />
                Use reviewer access
              </button>
              <button
                className="button secondary"
                disabled={busy}
                onClick={() => connect(config.demo_tokens!.operator)}
              >
                <KeyRound size={16} />
                Use operator access
              </button>
              <small>
                Reviewers decide. Operators queue fresh evidence. Demo credentials cannot access
                GitHub.
              </small>
            </div>
          )}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void connect(credential.trim());
            }}
          >
            <label htmlFor="access-token">Access token</label>
            <input
              id="access-token"
              type="password"
              autoComplete="off"
              placeholder="Paste your workspace token"
              value={credential}
              onChange={(e) => setCredential(e.target.value)}
              required
            />
            <p className="form-help">
              Use the reviewer or operator token configured for this service.
            </p>
            {error && (
              <p className="form-error" role="alert">
                {error}
              </p>
            )}
            <button
              className="button primary full"
              type="submit"
              disabled={busy || !credential.trim()}
            >
              {busy ? <Loader2 size={15} className="spin" /> : <KeyRound size={15} />}Connect
              workspace
            </button>
          </form>
        </ModalFrame>
      )}
      {modal === 'queue' && (
        <ModalFrame
          title="Start a new review"
          subtitle="Gather fresh pull request evidence and apply your workspace’s review policy."
          onClose={closeModal}
        >
          {session?.role !== 'operator' ? (
            <>
              <div className="permission-note">
                <KeyRound size={20} />
                <div>
                  <strong>Operator access is required</strong>
                  <p>
                    Switch to an operator connection to queue a review. Named reviewers can sign off
                    on the results.
                  </p>
                </div>
              </div>
              {config?.demo_tokens ? (
                <button
                  className="button primary full"
                  onClick={() => connect(config.demo_tokens!.operator)}
                >
                  Switch to demo operator
                  <ArrowUpRight size={14} />
                </button>
              ) : (
                <button className="button primary full" onClick={() => setModal('connect')}>
                  Change connection
                </button>
              )}
            </>
          ) : (
            <form onSubmit={enqueue}>
              <label htmlFor="review-repo">Repository</label>
              <select
                id="review-repo"
                value={newRepo}
                onChange={(e) => setNewRepo(e.target.value)}
                required
              >
                {session.repositories.map((r) => (
                  <option key={r}>{r}</option>
                ))}
              </select>
              <label htmlFor="pr-number">Pull request number</label>
              <input
                id="pr-number"
                type="number"
                min="1"
                step="1"
                value={prNumber}
                onChange={(e) => setPrNumber(e.target.value)}
                required
              />
              {session.demo && (
                <p className="form-help">
                  Sample pull requests available here{' '}
                  {latest
                    .filter((r) => r.repository === newRepo)
                    .map((r) => r.number)
                    .sort((a, b) => a - b)
                    .map((n) => `#${n}`)
                    .join(', ')}
                  . No GitHub requests are made.
                </p>
              )}
              {error && (
                <p className="form-error" role="alert">
                  {error}
                </p>
              )}
              <button
                className="button primary full"
                type="submit"
                disabled={busy || !!job || !prNumber}
              >
                {busy ? <Loader2 className="spin" size={15} /> : <GitPullRequest size={15} />}Queue
                review
              </button>
            </form>
          )}
        </ModalFrame>
      )}
      {(modal === 'approve' || modal === 'reject' || modal === 'publish') && active && (
        <ModalFrame
          title={
            modal === 'publish'
              ? 'Publish this review to GitHub?'
              : modal === 'approve'
                ? 'Add your sign-off'
                : 'Record your concerns'
          }
          subtitle={`${active.repository} · #${active.number} · ${active.head_sha.slice(0, 7)}`}
          onClose={closeModal}
        >
          <form onSubmit={action}>
            {modal === 'publish' ? (
              <div className="permission-note">
                <ExternalLink size={20} />
                <p>
                  This sends an APPROVE review to GitHub using the service account. Your recorded
                  reason and reviewer name will be included. Evidence is refreshed before
                  submission.
                </p>
              </div>
            ) : (
              <>
                {riskFindings.length > 0 && (
                  <RiskChecklist
                    findings={riskFindings}
                    checked={acknowledged}
                    onChange={setAcknowledged}
                  />
                )}
                <label htmlFor="review-reason">
                  {modal === 'approve'
                    ? 'Why are you approving this change?'
                    : 'What needs to change?'}
                </label>
                <textarea
                  id="review-reason"
                  placeholder="Describe what you inspected and why you reached this decision…"
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  minLength={10}
                  maxLength={2000}
                  required
                  rows={5}
                />
                <div className="form-help reason-count">
                  <span>At least 10 characters. Saved in the audit history.</span>
                  <span>{reason.trim().length}/2000</span>
                </div>
                <div className="safe-action-note">
                  <ShieldCheck size={15} />
                  {session?.demo
                    ? 'Demo decision only. Nothing will be posted to GitHub.'
                    : 'This records your decision locally. Publishing is a separate action.'}
                </div>
              </>
            )}
            {error && (
              <p className="form-error" role="alert">
                {error}
              </p>
            )}
            <div className="modal-actions">
              <button
                className="button secondary"
                type="button"
                onClick={closeModal}
                disabled={busy}
              >
                Cancel
              </button>
              <button
                className={`button ${modal === 'reject' ? 'danger' : 'primary'}`}
                type="submit"
                disabled={
                  busy ||
                  (modal !== 'publish' && reason.trim().length < 10) ||
                  riskFindings.some((f) => !acknowledged.includes(f.code))
                }
              >
                {busy ? (
                  <Loader2 className="spin" size={15} />
                ) : modal === 'reject' ? (
                  <X size={15} />
                ) : (
                  <Check size={15} />
                )}{' '}
                {busy
                  ? 'Checking and saving…'
                  : modal === 'publish'
                    ? 'Publish approved review'
                    : modal === 'approve'
                      ? 'Confirm approval'
                      : 'Reject review'}
              </button>
            </div>
          </form>
        </ModalFrame>
      )}
      {modal === 'guide' && (
        <ModalFrame
          title="A clearer path to sign-off"
          subtitle="ApprovalFlow gathers the context. A reviewer makes the call."
          onClose={closeModal}
        >
          <div className="guide-steps">
            {[
              [
                '01',
                'Gather the evidence',
                'An operator queues a pull request, or a signed GitHub webhook starts a review.',
              ],
              [
                '02',
                'Understand the recommendation',
                'Inspect the exact commit’s CI checks, sensitive files, test signals, and policy findings.',
              ],
              [
                '03',
                'Make an accountable decision',
                'A named reviewer approves or rejects with a reason. Evidence is refreshed before approval.',
              ],
            ].map(([num, title, description]) => (
              <div key={num}>
                <span>{num}</span>
                <div>
                  <strong>{title}</strong>
                  <p>{description}</p>
                </div>
              </div>
            ))}
          </div>
          <div className="safe-action-note">
            <Sparkles size={17} />
            <span>
              {session?.demo
                ? 'Use the Demo CI control to fail a required check, then restore it. Each change runs the worker again. Decisions are local and a restart resets the samples.'
                : 'Recommendations use explainable rules, not an LLM. Test naming is a signal, not proof of coverage. Human review and GitHub branch protection remain essential.'}
            </span>
          </div>
          <button className="button primary full" onClick={closeModal}>
            Back to the workspace
            <ArrowUpRight size={15} />
          </button>
        </ModalFrame>
      )}
    </div>
  );
}

function message(error: unknown) {
  return error instanceof Error ? error.message : 'Something went wrong. Please try again.';
}
