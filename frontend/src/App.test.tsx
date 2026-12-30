import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import App from './App';
import { latestDecisions, type Decision, type Session } from './types';

function decision(id: string, number: number, outcome: 'READY' | 'REVIEW' | 'BLOCKED'): Decision {
  return {
    id,
    number,
    repository: 'team/service',
    head_sha: 'a'.repeat(40),
    base_sha: 'b'.repeat(40),
    author: 'maya',
    created_at: Date.now() / 1000 - 60,
    revision: 1,
    resolution: null,
    evidence: {
      title:
        outcome === 'BLOCKED'
          ? 'Fix broken catalog tests'
          : outcome === 'READY'
            ? 'Improve setup guide'
            : 'Update payment limits',
      author: 'maya',
      draft: false,
      mergeable: true,
      required_checks: [{ name: 'test', app_id: 15368 }],
      files: [{ filename: 'README.md', status: 'modified', additions: 2, deletions: 1 }],
      checks: [
        {
          name: 'test',
          app_id: 15368,
          status: 'completed',
          conclusion: outcome === 'BLOCKED' ? 'failure' : 'success',
          head_sha: 'a'.repeat(40),
        },
      ],
    },
    recommendation: {
      outcome,
      policy_version: 'v1',
      changed_lines: 3,
      changed_files: 1,
      findings: [
        {
          code:
            outcome === 'BLOCKED'
              ? 'required_ci'
              : outcome === 'READY'
                ? 'low_risk'
                : 'sensitive_paths',
          message: 'Inspect the supporting evidence.',
          severity: outcome === 'BLOCKED' ? 'block' : outcome === 'READY' ? 'info' : 'review',
          paths: [],
        },
      ],
    },
    audit: [
      {
        id: 'e1',
        decision_id: id,
        at: Date.now() / 1000 - 60,
        actor: 'policy',
        action: 'evaluated',
        reason: 'v1',
      },
    ],
    publication: null,
  };
}
function server(
  options: { live?: boolean; stale?: boolean; llm?: boolean; llmFailure?: boolean } = {},
) {
  const rows = [
    decision('review', 142, 'REVIEW'),
    decision('ready', 143, 'READY'),
    decision('blocked', 144, 'BLOCKED'),
  ];
  const session: Session = {
    demo_checks: !options.live,
    patch_preview_enabled: true,
    llm_audit_enabled: options.llm,
    actor: 'reviewer',
    role: 'reviewer',
    repositories: ['team/service'],
    publication_enabled: false,
    demo: !options.live,
    policy: {
      version: 'v1',
      max_lines: 300,
      max_files: 15,
      required_checks: [{ name: 'test', app_id: 15368 }],
      sensitive_patterns: ['**/auth/**'],
    },
  };
  const calls: { path: string; body?: any; token: string }[] = [];
  let finishedId = 'review';
  const fetch = vi.fn(async (path: string, init: RequestInit = {}) => {
    const token = (init.headers as Record<string, string>)?.Authorization || '';
    calls.push({ path, body: init.body ? JSON.parse(String(init.body)) : undefined, token });
    const respond = (data: unknown, status = 200) =>
      ({ ok: status < 400, status, json: async () => data }) as Response;
    if (path === '/app-config')
      return respond({
        demo: !options.live,
        ...(!options.live
          ? { demo_tokens: { reviewer: 'review-token', operator: 'operator-token' } }
          : {}),
      });
    if (options.live && token !== 'Bearer valid-token')
      return respond({ detail: 'Valid bearer token required' }, 401);
    if (path === '/session')
      return respond({
        ...session,
        ...(token === 'Bearer operator-token' ? { actor: 'operator', role: 'operator' } : {}),
      });
    if (path === '/decisions' || path.startsWith('/decisions?include='))
      return respond(structuredClone(rows));
    if (path === '/reviews') return respond({ job_id: 'job1' }, 202);
    if (path === '/jobs/job1') return respond({ status: 'done', decision_id: finishedId });
    const row = rows.find((d) => path.startsWith(`/decisions/${d.id}`));
    if (row && (path.endsWith('/recheck') || path.endsWith('/demo-check'))) {
      finishedId = 'fresh';
      const latest = decision(finishedId, row.number, 'BLOCKED');
      latest.evidence.title = row.evidence.title;
      rows.unshift(latest);
      return respond({ job_id: 'job1' }, 202);
    }
    if (row && path.endsWith('/llm-audit')) {
      if (options.llmFailure) {
        row.llm_audit = { id: 'audit1', state: 'unavailable', report: null };
        return respond({ detail: 'Audit unavailable; request a fresh review' }, 503);
      }
      row.llm_audit = { id: 'audit1', state: 'completed', report: { findings: [] } };
      return respond(structuredClone(row.llm_audit));
    }
    if (row && path.endsWith('/resolve')) {
      if (options.stale)
        return respond({ detail: 'Evidence or policy changed; request a fresh review' }, 409);
      const body = JSON.parse(String(init.body));
      row.resolution = body.action;
      row.revision++;
      row.audit!.push({
        id: 'e2',
        decision_id: row.id,
        at: Date.now() / 1000,
        actor: 'reviewer',
        action: body.action,
        reason: body.reason,
      });
      return respond({ resolution: body.action, revision: row.revision });
    }
    return row ? respond(structuredClone(row)) : respond({ detail: 'Not found' }, 404);
  });
  vi.stubGlobal('fetch', fetch);
  return { rows, calls, fetch };
}
async function boot() {
  render(<App />);
  await screen.findByRole('heading', { name: 'Why this recommendation?' });
}

test('required LLM audit gates approval until the reviewer acknowledges its report', async () => {
  const backend = server({ llm: true });
  await boot();
  const user = userEvent.setup();
  expect(screen.getByRole('button', { name: 'Approve review' })).toBeDisabled();
  await user.click(screen.getByRole('tab', { name: 'LLM audit' }));
  await user.click(screen.getByRole('button', { name: 'Run LLM audit' }));
  const checkbox = await screen.findByRole('checkbox', { name: /I inspected this audit/ });
  expect(screen.getByRole('button', { name: 'Approve review' })).toBeDisabled();
  await user.click(checkbox);
  expect(screen.getByRole('button', { name: 'Approve review' })).toBeEnabled();
  await user.click(screen.getByRole('button', { name: 'Approve review' }));
  const dialog = screen.getByRole('dialog');
  await user.click(within(dialog).getByRole('checkbox'));
  fireEvent.change(within(dialog).getByRole('textbox'), {
    target: { value: 'Inspected model findings and verified changes' },
  });
  await user.click(within(dialog).getByRole('button', { name: 'Confirm approval' }));
  await waitFor(() =>
    expect(backend.calls.find((c) => c.path.endsWith('/resolve'))?.body.expected_audit_id).toBe(
      'audit1',
    ),
  );
});

test('unavailable LLM audit remains visible and does not enable approval', async () => {
  server({ llm: true, llmFailure: true });
  await boot();
  const user = userEvent.setup();
  await user.click(screen.getByRole('tab', { name: 'LLM audit' }));
  await user.click(screen.getByRole('button', { name: 'Run LLM audit' }));
  await screen.findByText(/Audit unavailable. Approval remains blocked/);
  expect(screen.getByRole('button', { name: 'Approve review' })).toBeDisabled();
});

test('disabled audit states its scope without offering an external request', async () => {
  server();
  await boot();
  await userEvent.setup().click(screen.getByRole('tab', { name: 'LLM audit' }));
  expect(screen.getByText(/External LLM audit is disabled/)).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Run LLM audit' })).not.toBeInTheDocument();
});

test('demo loads real-shaped evidence and distinguishes required human review', async () => {
  server();
  await boot();
  expect(
    screen.getByRole('heading', { name: 'A human review makes the difference.' }),
  ).toBeVisible();
  expect(screen.getByRole('button', { name: 'Approve review' })).toBeEnabled();
  expect(screen.queryByRole('button', { name: 'Publish to GitHub' })).not.toBeInTheDocument();
  expect(localStorage.setItem).not.toHaveBeenCalled();
  expect(sessionStorage.setItem).not.toHaveBeenCalled();
});

test('historical recommendations explain why decision actions are disabled', async () => {
  const backend = server();
  backend.rows[0].is_current = false;
  await boot();
  expect(screen.getByRole('button', { name: 'Approve review' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Reject' })).toBeDisabled();
  expect(screen.getByText(/Historical recommendation:/)).toBeVisible();
  expect(screen.getByText('A newer review supersedes this recommendation.')).toBeVisible();
});
test('review navigation follows the filtered list and stops at either end', async () => {
  server();
  await boot();
  const user = userEvent.setup();
  const previous = screen.getByRole('button', { name: 'Previous pull request' });
  const next = screen.getByRole('button', { name: 'Next pull request' });
  expect(previous).toBeDisabled();
  await user.click(next);
  await screen.findByRole('heading', { name: 'Ready for your final sign-off.' });
  expect(previous).toBeEnabled();
  await user.click(previous);
  await screen.findByRole('heading', { name: 'A human review makes the difference.' });
  await user.click(screen.getByRole('button', { name: 'Blocked' }));
  await screen.findByRole('heading', { name: 'Let’s resolve the blockers first.' });
  expect(previous).toBeDisabled();
  expect(next).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Blocked' })).toHaveAttribute('aria-pressed', 'true');
  await user.click(screen.getByRole('tab', { name: 'Files changed (1)' }));
  await user.click(screen.getByRole('button', { name: 'Decision history' }));
  expect(screen.getByRole('tab', { name: 'Overview' })).toHaveAttribute('aria-selected', 'true');
});

test('search and filters select matching evidence and handle empty results', async () => {
  server();
  await boot();
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Blocked' }));
  await screen.findByRole('heading', { name: 'Let’s resolve the blockers first.' });
  expect(screen.getByRole('button', { name: 'Approve review' })).toBeDisabled();
  await user.type(screen.getByRole('textbox', { name: 'Search pull requests' }), 'not-a-match');
  expect(await screen.findByRole('heading', { name: 'No matching reviews' })).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Clear filters' }));
  await screen.findByRole('heading', { name: 'Why this recommendation?' });
});
test('approval requires a meaningful reason and uses the displayed revision', async () => {
  const backend = server();
  await boot();
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Approve review' }));
  const dialog = screen.getByRole('dialog');
  expect(within(dialog).getByRole('button', { name: 'Confirm approval' })).toBeDisabled();
  fireEvent.change(within(dialog).getByRole('textbox'), {
    target: { value: 'Reviewed sensitive paths and verified the test results.' },
  });
  expect(within(dialog).getByRole('button', { name: 'Confirm approval' })).toBeDisabled();
  await user.click(
    within(dialog).getByRole('checkbox', { name: /I inspected the protected files/ }),
  );
  await user.click(within(dialog).getByRole('button', { name: 'Confirm approval' }));
  expect(await screen.findByText('Approved and recorded')).toBeVisible();
  expect(backend.calls.find((c) => c.path === '/decisions/review/resolve')?.body).toEqual({
    action: 'approve',
    acknowledged_findings: ['sensitive_paths'],
    expected_revision: 1,
    reason: 'Reviewed sensitive paths and verified the test results.',
  });
  await user.click(screen.getByRole('button', { name: 'View activity' }));
  expect(
    await screen.findByText('Reviewed sensitive paths and verified the test results.'),
  ).toBeVisible();
});
test('stale evidence produces a visible conflict and never optimistic approval', async () => {
  server({ stale: true });
  await boot();
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Approve review' }));
  fireEvent.change(screen.getByRole('dialog').querySelector('textarea')!, {
    target: { value: 'Checked the supporting evidence.' },
  });
  await user.click(within(screen.getByRole('dialog')).getByRole('checkbox'));
  await user.click(screen.getByRole('button', { name: 'Confirm approval' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Evidence or policy changed');
  expect(screen.queryByText('Approved and recorded')).not.toBeInTheDocument();
});
test('blocked changes can be rejected with a recorded reason', async () => {
  const backend = server();
  await boot();
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Blocked' }));
  await screen.findByRole('heading', { name: 'Let’s resolve the blockers first.' });
  await user.click(screen.getByRole('button', { name: 'Reject' }));
  fireEvent.change(screen.getByRole('dialog').querySelector('textarea')!, {
    target: { value: 'Please fix the failing catalog tests.' },
  });
  await user.click(screen.getByRole('button', { name: 'Reject review' }));
  await waitFor(() => expect(backend.rows[2].resolution).toBe('reject'));
});

test('ready sign-off skips risk attestations, and a reviewer can recheck after a stale result', async () => {
  const backend = server({ stale: true });
  await boot();
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Ready' }));
  await screen.findByRole('heading', { name: 'Ready for your final sign-off.' });
  await user.click(screen.getByRole('button', { name: 'Approve review' }));
  const dialog = within(screen.getByRole('dialog'));
  expect(dialog.queryByRole('checkbox')).not.toBeInTheDocument();
  fireEvent.change(dialog.getByRole('textbox'), { target: { value: 'Reviewed setup changes.' } });
  await user.click(dialog.getByRole('button', { name: 'Confirm approval' }));
  await screen.findByRole('alert');
  await user.click(await screen.findByRole('button', { name: 'Recheck PR' }));
  await screen.findByRole('heading', { name: 'Let’s resolve the blockers first.' });
  expect(backend.calls).toContainEqual(
    expect.objectContaining({ path: '/decisions/ready/recheck', token: 'Bearer review-token' }),
  );
  expect(screen.getByRole('button', { name: 'Approve review' })).toBeDisabled();
  expect(screen.getByRole('button', { name: /Review pull request 143/ })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
});

test('demo submits the selected CI input and reads back the worker result', async () => {
  const backend = server();
  await boot();
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Simulate failure' }));
  await screen.findByRole('button', { name: 'Simulate success' });
  expect(backend.calls.find((c) => c.path === '/decisions/review/demo-check')?.body).toEqual({
    name: 'test',
    app_id: 15368,
    conclusion: 'failure',
  });
  expect(screen.getByRole('button', { name: 'Approve review' })).toBeDisabled();
});

test('check counts exclude wrong producers, duplicate runs and stale evidence', async () => {
  const backend = server();
  const row = backend.rows[0];
  const run = row.evidence.checks[0];
  row.evidence.required_checks!.push(
    { name: 'lint', app_id: 15368 },
    { name: 'build', app_id: 15368 },
  );
  row.evidence.checks.push(
    { ...run },
    { ...run, name: 'lint', app_id: 99 },
    { ...run, name: 'build', head_sha: 'b'.repeat(40) },
  );
  await boot();
  expect(screen.getByText('0/3')).toBeVisible();
});
test('operator access queues a request and polls it to a fresh recommendation', async () => {
  const backend = server();
  await boot();
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Connection and account' }));
  await user.click(screen.getByRole('button', { name: 'Use operator access' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  await user.click(screen.getByRole('button', { name: 'New review' }));
  const prNumber = screen.getByRole('spinbutton', { name: 'Pull request number' });
  expect(prNumber).toHaveValue(null);
  expect(screen.getByRole('button', { name: 'Queue review' })).toBeDisabled();
  await user.type(prNumber, '143');
  await user.click(screen.getByRole('button', { name: 'Queue review' }));
  expect(
    await screen.findByText('Fresh evidence is ready. Open the recommendation below.'),
  ).toBeVisible();
  expect(backend.calls.find((c) => c.path === '/reviews')).toMatchObject({
    token: 'Bearer operator-token',
    body: { repository: 'team/service', number: 143 },
  });
});
test('live mode requires authentication and reports an invalid token', async () => {
  server({ live: true });
  render(<App />);
  const user = userEvent.setup();
  await screen.findByRole('dialog');
  await user.type(screen.getByLabelText('Access token'), 'invalid-token');
  await user.click(screen.getByRole('button', { name: 'Connect workspace' }));
  expect(await within(screen.getByRole('dialog')).findByRole('alert')).toHaveTextContent(
    'Valid bearer token required',
  );
  await user.clear(screen.getByLabelText('Access token'));
  await user.type(screen.getByLabelText('Access token'), 'valid-token');
  await user.click(screen.getByRole('button', { name: 'Connect workspace' }));
  await screen.findByRole('heading', { name: 'Why this recommendation?' });
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Simulate failure' })).not.toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Open on GitHub' })).toHaveAttribute(
    'href',
    'https://github.com/team/service/pull/142',
  );
  expect(localStorage.setItem).not.toHaveBeenCalled();
});

test('a GitHub check link opens the exact historical review after sign-in', async () => {
  const id = 'a'.repeat(32);
  const backend = server({ live: true });
  backend.rows.push({ ...decision(id, 142, 'READY'), is_current: false });
  window.history.replaceState(null, '', `/#/workspace?review=${id}`);
  render(<App />);
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText('Access token'), 'valid-token');
  await user.click(screen.getByRole('button', { name: 'Connect workspace' }));
  const historicalRow = await screen.findByRole('button', {
    name: 'Review pull request 142: Improve setup guide',
  });
  expect(historicalRow).toHaveAttribute('aria-pressed', 'true');
  expect(backend.calls).toContainEqual(
    expect.objectContaining({ path: `/decisions?include=${id}` }),
  );
  await waitFor(() =>
    expect(backend.calls.some((call) => call.path === `/decisions/${id}`)).toBe(true),
  );
});
test('the overview explains a change from ready to blocked', async () => {
  const backend = server();
  const review = backend.rows[0];
  review.recommendation.outcome = 'BLOCKED';
  review.evidence.checks[0].conclusion = 'failure';
  review.comparison = {
    previous_id: 'previous',
    previous_outcome: 'READY',
    checks: [{ name: 'test', app_id: 15368, before: ['success'], after: ['failure'] }],
    context: [],
    new_findings: [
      { code: 'required_ci', severity: 'block', message: 'The required test failed.', paths: [] },
    ],
    cleared_findings: [],
  };

  await boot();
  const panel = screen.getByRole('region', { name: 'What changed since the previous review?' });
  expect(within(panel).getByText('READY → BLOCKED')).toBeVisible();
  expect(within(panel).getByText('success → failure')).toBeVisible();
  expect(within(panel).getByText('The required test failed.')).toBeVisible();
});

test('policy and measured-results pages expose scope rather than production claims', async () => {
  server();
  await boot();
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Review policy' }));
  expect(await screen.findByRole('heading', { name: 'Required CI checks' })).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Measured results' }));
  expect(await screen.findByText('Measured locally. Scoped honestly.')).toBeVisible();
  expect(screen.getByText(/an independent safety benchmark would require/i)).toBeVisible();
});
test('repeated analysis keeps the newest snapshot in the inbox without discarding history', () => {
  const old = decision('old', 142, 'READY'),
    fresh = decision('fresh', 142, 'BLOCKED');
  expect(latestDecisions([fresh, old])).toEqual([fresh]);
});

test('product overview opens the functioning review workspace', async () => {
  server();
  window.history.replaceState(null, '', '/');
  render(<App />);
  const user = userEvent.setup();
  expect(screen.getByRole('heading', { name: /Your next merge/ })).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Open review workspace' }));
  await screen.findByRole('heading', { name: 'Why this recommendation?' });
  expect(window.location.hash).toBe('#/workspace');
});

test('product preview switches to actual check evidence and results link opens measurements', async () => {
  server();
  window.history.replaceState(null, '', '/');
  render(<App />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('tab', { name: 'CI evidence' }));
  expect(await screen.findByRole('tabpanel', { name: 'CI evidence preview' })).toHaveTextContent(
    'GitHub app 15368',
  );
  await user.click(screen.getByRole('button', { name: 'Inspect the full results' }));
  expect(await screen.findByText('Measured locally. Scoped honestly.')).toBeVisible();
});

test('opening a pull request from the product preview selects that request', async () => {
  server();
  window.history.replaceState(null, '', '/');
  render(<App />);
  const user = userEvent.setup();
  const request = await screen.findByRole('button', { name: /#143 Ready Improve setup guide/ });
  await user.click(request);
  expect(
    await screen.findByRole('heading', { name: 'Ready for your final sign-off.' }),
  ).toBeVisible();
});
