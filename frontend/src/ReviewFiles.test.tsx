import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ReviewFiles from './ReviewFiles';
import type { Decision } from './types';

const decision: Decision = {
  id: 'review1',
  repository: 'team/service',
  number: 14,
  author: 'developer',
  revision: 1,
  resolution: null,
  head_sha: 'a'.repeat(40),
  base_sha: 'b'.repeat(40),
  created_at: 123,
  recommendation: {
    outcome: 'REVIEW',
    policy_version: 'v1',
    changed_files: 3,
    changed_lines: 4,
    findings: [
      {
        code: 'sensitive_paths',
        message: 'Inspect the new login flow.',
        severity: 'review',
        paths: ['auth/new #1.ts'],
      },
    ],
  },
  evidence: {
    author: 'developer',
    draft: false,
    mergeable: true,
    checks: [],
    files: [
      { filename: 'README', additions: 1, deletions: 1, status: 'modified' },
      {
        filename: 'auth/new #1.ts',
        previous_filename: 'old #1.ts',
        additions: 1,
        deletions: 0,
        status: 'renamed',
      },
      { filename: 'removed.ts', additions: 0, deletions: 1, status: 'removed' },
    ],
  },
};
const props = { decision, token: 'review-token', demo: true };
const files = [
  {
    filename: 'README',
    patch: '@@ -11 +12 @@\n-old\n+<b>new</b>',
    complete: true,
    withheld: false,
  },
  { filename: 'auth/new #1.ts', patch: '+login()', complete: false, withheld: false },
  { filename: 'removed.ts', patch: '-private', complete: false, withheld: true },
];

function response(data: unknown, status = 200) {
  return { ok: status < 400, status, json: async () => data };
}

test('requests one authenticated snapshot on demand, renders inert text and respects file visibility', async () => {
  const user = userEvent.setup();
  const fetch = vi.fn().mockResolvedValue(response({ files }));
  vi.stubGlobal('fetch', fetch);
  render(<ReviewFiles {...props} />);
  expect(fetch).not.toHaveBeenCalled();
  const readme = screen.getByRole('button', { name: /README/ });
  await user.click(readme);
  expect(await screen.findByText('+<b>new</b>')).toBeVisible();
  expect(screen.getByText('-old').parentElement).toHaveTextContent('11');
  expect(screen.getByText('+<b>new</b>').parentElement).toHaveTextContent('12');
  expect(fetch).toHaveBeenCalledWith(
    '/decisions/review1/patches',
    expect.objectContaining({
      cache: 'no-store',
      headers: expect.objectContaining({ Authorization: 'Bearer review-token' }),
    }),
  );
  await user.click(readme);
  expect(readme).toHaveAttribute('aria-expanded', 'false');
  await user.click(screen.getByRole('button', { name: /new #1/ }));
  expect(screen.getByText(/Partial diff/)).toBeVisible();
  expect(screen.getByText('+login()')).toBeVisible();
  expect(screen.queryByRole('link')).toBeNull();
  await user.click(screen.getByRole('button', { name: /removed.ts/ }));
  expect(screen.getByText(/Patch withheld/)).toBeVisible();
  expect(screen.queryByText('-private')).toBeNull();
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(localStorage.setItem).not.toHaveBeenCalled();
  expect(sessionStorage.setItem).not.toHaveBeenCalled();
});

test('a finding opens its file and live links point to the correct commit and escaped paths', async () => {
  const user = userEvent.setup();
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response({ files: [] })));
  const repo = 'https://github.com/team/service';
  render(<ReviewFiles {...props} demo={false} focusPath="auth/new #1.ts" />);
  expect(screen.getByRole('button', { name: /new #1/ })).toHaveFocus();
  expect(screen.getByText(/Inspect the new login flow/)).toBeVisible();
  expect(await screen.findByText(/No text diff/)).toBeVisible();
  expect(screen.getByRole('link', { name: /Pinned diff/ })).toHaveAttribute(
    'href',
    `${repo}/compare/${decision.base_sha}...${decision.head_sha}`,
  );
  expect(screen.getByRole('link', { name: /File at/ })).toHaveAttribute(
    'href',
    `${repo}/blob/${decision.head_sha}/auth/new%20%231.ts`,
  );
  expect(screen.getByRole('link', { name: /Original at/ })).toHaveAttribute(
    'href',
    `${repo}/blob/${decision.base_sha}/old%20%231.ts`,
  );
  await user.click(screen.getByRole('button', { name: /removed.ts/ }));
  expect(screen.getByRole('link', { name: /Original at/ })).toHaveAttribute(
    'href',
    `${repo}/blob/${decision.base_sha}/removed.ts`,
  );
  expect(screen.queryByRole('link', { name: /File at/ })).toBeNull();
});

test('disabled previews provide pinned links and findings without fetching source', () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  render(<ReviewFiles {...props} demo={false} previewEnabled={false} focusPath="auth/new #1.ts" />);
  expect(screen.getByText(/Open the pinned diff/)).toBeVisible();
  expect(screen.getByText(/Inspect the new login flow/)).toBeVisible();
  expect(screen.getByRole('link', { name: /File at/ })).toBeVisible();
  expect(fetch).not.toHaveBeenCalled();
});

test('allows a retry on service failure and directs stale evidence to a fresh review', async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(response({}, 503))
    .mockResolvedValueOnce(response({}, 409));
  vi.stubGlobal('fetch', fetch);
  render(<ReviewFiles {...props} focusPath="README" />);
  await userEvent.setup().click(await screen.findByRole('button', { name: 'Try again' }));
  expect(await screen.findByText(/Recheck PR/)).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
});

test('changes of identity and decision discard the loaded diff', async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(response({ files }))
    .mockResolvedValueOnce(response({ files: [] }))
    .mockResolvedValueOnce(response({ files }));
  vi.stubGlobal('fetch', fetch);
  const { rerender } = render(<ReviewFiles {...props} focusPath="README" />);
  await screen.findByText('-old');
  rerender(<ReviewFiles {...props} token="new" focusPath="README" />);
  expect(screen.queryByText('-old')).toBeNull();
  await screen.findByText(/No text diff/);
  rerender(
    <ReviewFiles
      {...props}
      token="new"
      decision={{ ...decision, id: 'review2' }}
      focusPath="README"
    />,
  );
  await waitFor(() =>
    expect(fetch).toHaveBeenCalledWith('/decisions/review2/patches', expect.anything()),
  );
  expect(await screen.findByText('-old')).toBeVisible();
});
