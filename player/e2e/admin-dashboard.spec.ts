import { test, expect, type Page, type Route } from '@playwright/test';

// Fully mocked UI checks should fail in seconds, not inherit the 15-minute
// media-playback timeout from the shared Playwright config.
test.use({ expect: { timeout: 5000 }, timeout: 60_000 });

// Administrator page (/admin) against fully offline page.route() mocks, in
// the style of auth-recovery.spec.ts / library-scroll.spec.ts. The real
// /api/admin routes live behind the owner's Tailscale-only proxy (they 404
// from the public listener — invariant G1), so these tests mock exactly the
// payloads the page renders: jobs with failure detail and discrepancy flags,
// the job-detail trace with its evidence checklist, node use switches, and
// the routing/RunPod-limit controls.

const FAILED_ID = 'e2eadminfailedjob00000000000000001';
const READY_ID = 'e2eadmintreadyjob000000000000000001';
const SECOND_FAILED_ID = 'e2eadminfailedjob00000000000000002';
const TRACK_ID = 'e2e-track-id-000000000000000000000001';
const NOW = () => new Date().toISOString();
const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString();

interface Captured {
  puts: Array<Record<string, unknown>>;
  nodePosts: string[];
  statusQueries: string[];
  s3Queries: string[];
}

const failedJob = () => ({
  jobId: FAILED_ID,
  status: 'failed',
  stage: 'failed',
  sourceType: 'url',
  title: 'Broken Ballad',
  artist: 'E2E',
  attempt: 2,
  executor: 'runpod',
  runpodJobId: 'rp-77',
  workerPhase: 'failed',
  workerHeartbeatAt: minutesAgo(12),
  errorCode: 'RUNPOD_DISPATCH_FAILED',
  errorDetail: 'RunPod job rp-77 FAILED: cuda out of memory on worker gpu-3',
  leaseOwner: null,
  leaseExpiresAt: null,
  nextRetryAt: null,
  trackId: null,
  createdAt: minutesAgo(30),
  updatedAt: minutesAgo(12),
  flags: ['assignment_stalled', 'open_assignment_on_terminal_job'],
});

const readyJob = () => ({
  jobId: READY_ID,
  status: 'ready',
  stage: 'ready',
  sourceType: 'upload',
  title: 'Golden Take',
  artist: 'E2E',
  attempt: 0,
  executor: 'node:mac-mini',
  runpodJobId: null,
  workerPhase: null,
  workerHeartbeatAt: null,
  errorCode: null,
  errorDetail: null,
  leaseOwner: null,
  leaseExpiresAt: null,
  nextRetryAt: null,
  trackId: 'e2e-track-id-000000000000000000000001',
  createdAt: minutesAgo(90),
  updatedAt: minutesAgo(80),
  flags: [],
});

const nodesPayload = () => ({
  nodes: [
    {
      id: 'mac-mini',
      displayName: 'Mac mini',
      online: true,
      separationEnabled: true,
      downloadEnabled: true,
      capabilities: { download: true, separate: true, device: 'mps' },
      agentVersion: '0.4.0',
      lastSeenAt: minutesAgo(0.2),
      busyAssignmentId: 'e2e-assignment-000000000000001',
      currentAssignment: {
        id: 'e2e-assignment-000000000000001',
        jobId: FAILED_ID,
        kind: 'separate',
        status: 'running',
        phase: 'separate: 80%',
        heartbeatAt: minutesAgo(14),
        createdAt: minutesAgo(20),
      },
    },
    {
      id: 'dell-9530',
      displayName: 'Dell 9530',
      online: false,
      separationEnabled: false,
      downloadEnabled: true,
      capabilities: { separate: true, device: 'cuda' },
      agentVersion: '0.4.0',
      lastSeenAt: minutesAgo(240),
      busyAssignmentId: null,
      currentAssignment: null,
    },
  ],
  onlineSeconds: 45,
});

const trackPayload = () => ({
  id: TRACK_ID,
  title: 'Published Song',
  artist: 'Library Artist',
  durationSeconds: 42,
  generation: 1,
  createdAt: minutesAgo(100),
  deletedAt: null,
  jobId: READY_ID,
});

const settingsPayload = () => ({
  nodeRouting: { value: 'prefer', source: 'environment', error: null },
  runpodMaxConcurrent: { value: 2, source: 'database', error: null },
  runpodConfigured: true,
  jobsAtRunpod: 1,
  nodeWaitSeconds: 120,
});

const runpodPayload = (workersMax: number | null = 2) => ({
  configured: true,
  manageable: true,
  maxWorkers: 10,
  workersMax,
  workersRunning: 1,
  error: workersMax === null ? 'RunPod answered HTTP 503' : null,
});

const detailPayload = (withS3: boolean) => ({
  job: {
    ...failedJob(),
    idempotencyKey: `${FAILED_ID}:2`,
    profileVersion: 1,
    inputChecksum: null,
    outputChecksums: null,
    stageTimings: { downloading: 4.2 },
  },
  derivedTrackId: 'e2e-track-id-000000000000000000000001',
  dispatchAttempt: {
    idempotencyKey: `${FAILED_ID}:2`,
    attemptPrefix: `tracks/e2e-track-id/1/separation/attempts/${FAILED_ID}`,
    runpodJobId: 'rp-77',
  },
  events: [
    { id: 1, event: 'created', detail: { source_type: 'url' }, createdAt: minutesAgo(30) },
    {
      id: 2,
      event: 'stage_completed',
      detail: { from: 'pending', to: 'downloading', duration_s: 0.1 },
      createdAt: minutesAgo(29),
    },
    {
      id: 3,
      event: 'runpod_dispatch_started',
      detail: { idempotency_key: `${FAILED_ID}:2`, attempt: 2 },
      createdAt: minutesAgo(28),
    },
    {
      id: 4,
      event: 'failed',
      detail: { stage: 'dispatched', error_code: 'RUNPOD_DISPATCH_FAILED' },
      createdAt: minutesAgo(12),
    },
  ],
  assignments: [
    {
      id: 'e2e-assignment-000000000000001',
      nodeId: 'mac-mini',
      kind: 'separate',
      status: 'running',
      idempotencyKey: `${FAILED_ID}:1`,
      phase: 'separate: 80%',
      heartbeatAt: minutesAgo(14),
      detail: null,
      createdAt: minutesAgo(20),
      updatedAt: minutesAgo(14),
    },
  ],
  track: null,
  evidence: [
    {
      stage: 'pending',
      name: 'created_event',
      expected: 'a created event records ingest',
      observed: 'present',
      proof: 'job_events',
      checkedAt: NOW(),
      status: 'ok',
    },
    {
      stage: 'dispatched',
      name: 'assignment_stall',
      expected: 'a heartbeat within 300s',
      observed: 'no heartbeat for 840s',
      proof: 'node_assignments.heartbeat_at',
      checkedAt: NOW(),
      status: 'mismatch',
    },
    ...(withS3
      ? [
          {
            stage: 'downloading',
            name: 'source',
            expected: 'sources/{track}/source.mp4 exists',
            observed: 'absent',
            proof: 'S3 HEAD sources/e2e-track-id/source.mp4',
            checkedAt: NOW(),
            status: 'missing',
          },
          {
            stage: 'downloading',
            name: 'source_receipt',
            expected: 'sources/{track}/source.json (A12)',
            observed: 'S3 check failed: bucket unreachable',
            proof: 'S3 HEAD sources/e2e-track-id/source.json',
            checkedAt: NOW(),
            status: 'unknown',
          },
        ]
      : []),
  ],
});

function routeAdminApi(page: Page, captured: Captured) {
  // Unrelated background polling never reaches the admin page, but keep the
  // generic stub first-registered so specific handlers win (Playwright tries
  // the most recently registered handler first).
  void page.route('**/api/**', (route) => route.fulfill({ json: {} }));

  // Job list: /api/admin/jobs with or without a ?status= query.
  void page.route('**/api/admin/jobs*', (route: Route) => {
    const url = new URL(route.request().url());
    const status = url.searchParams.get('status');
    captured.statusQueries.push(status ?? '(none)');
    const jobs = status === 'ready' ? [readyJob()] : [failedJob(), readyJob()];
    return route.fulfill({
      json: { jobs, total: jobs.length, limit: 50, offset: 0, counts: { failed: 1, ready: 1 }, dismissedCount: 0 },
    });
  });

  // Job detail (registered after the list route so /jobs/{id} wins).
  void page.route('**/api/admin/jobs/*', async (route: Route) => {
    const url = new URL(route.request().url());
    const withS3 = url.searchParams.get('verify') === 's3';
    if (withS3) captured.s3Queries.push(url.search);
    return route.fulfill({ json: detailPayload(withS3) });
  });

  void page.route('**/api/admin/nodes', (route) =>
    route.fulfill({ json: nodesPayload() })
  );

  void page.route('**/api/admin/runpod', (route) => route.fulfill({ json: runpodPayload() }));

  void page.route('**/api/admin/tracks*', (route) =>
    route.fulfill({ json: { tracks: [trackPayload()] } })
  );

  void page.route('**/api/admin/duplicates', (route) =>
    route.fulfill({ json: { groups: [] } })
  );

  void page.route('**/api/admin/settings', async (route: Route) => {
    if (route.request().method() === 'PUT') {
      captured.puts.push(route.request().postDataJSON() as Record<string, unknown>);
    }
    return route.fulfill({ json: settingsPayload() });
  });

  void page.route('**/api/admin/nodes/*/separation/disable', (route: Route) => {
    captured.nodePosts.push(route.request().url());
    return route.fulfill({ json: { ok: true, separationEnabled: false } });
  });
  void page.route('**/api/admin/nodes/*/separation/enable', (route: Route) =>
    route.fulfill({ json: { ok: true, separationEnabled: true } })
  );
}

test.describe('Admin page (/admin)', () => {
  test('lists failed jobs first with error code, full error text and flag badges', async ({
    page,
  }) => {
    const captured: Captured = { puts: [], nodePosts: [], statusQueries: [], s3Queries: [] };
    routeAdminApi(page, captured);
    await page.goto('/admin');

    // Routing summary and RunPod state render.
    await expect(page.getByText('1 at RunPod now')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText('RunPod configured')).toBeVisible();

    // The failed job card carries the structured code, the full error text,
    // and its discrepancy flags as badges.
    const failedCard = page.locator('button', { hasText: 'Broken Ballad' });
    await expect(failedCard).toBeVisible();
    await expect(failedCard.getByText('RUNPOD_DISPATCH_FAILED', { exact: false })).toBeVisible();
    await expect(
      failedCard.getByText('cuda out of memory on worker gpu-3', { exact: false })
    ).toBeVisible();
    await expect(failedCard.getByText('assignment stalled')).toBeVisible();
    await expect(failedCard.getByText('open assignment on terminal job')).toBeVisible();

    // Failed sorts before ready.
    const cards = page.locator('section[aria-label="Jobs"] button').filter({ hasText: /Broken Ballad|Golden Take/ });
    await expect(cards.first()).toContainText('Broken Ballad');

    // The status filter asks the API and the view follows.
    await page.getByLabel('Filter').selectOption('ready');
    await expect
      .poll(() => captured.statusQueries[captured.statusQueries.length - 1])
      .toBe('ready');
    await expect(page.locator('button', { hasText: 'Broken Ballad' })).toHaveCount(0);
    await expect(page.locator('button', { hasText: 'Golden Take' })).toBeVisible();
  });

  test('job detail shows the timeline, assignments and evidence, and Check storage calls verify=s3', async ({
    page,
  }) => {
    const captured: Captured = { puts: [], nodePosts: [], statusQueries: [], s3Queries: [] };
    routeAdminApi(page, captured);
    await page.goto('/admin');

    await page.locator('button', { hasText: 'Broken Ballad' }).click();
    const detail = page.locator('section[aria-label="Job detail"]');
    await expect(detail).toBeVisible({ timeout: 10_000 });

    // Timeline with wall-clock gaps and event details.
    await expect(detail.getByText('runpod_dispatch_started')).toBeVisible();
    await expect(detail.getByText('+1m').first()).toBeVisible();

    // The assignment with its node, status and stale heartbeat.
    await expect(detail.getByText('mac-mini')).toBeVisible();
    await expect(detail.getByText('separate: 80%')).toBeVisible();

    // Evidence checklist renders statuses; the S3 items are absent until
    // "Check storage" asks for them.
    await expect(detail.getByText('created_event')).toBeVisible();
    await expect(detail.getByText('no heartbeat for 840s')).toBeVisible();
    await expect(detail.getByText('source_receipt')).toHaveCount(0);

    await detail.getByRole('button', { name: 'Check storage' }).click();
    await expect
      .poll(() => captured.s3Queries.length)
      .toBeGreaterThan(0);
    await expect(detail.getByText('with storage checks')).toBeVisible();
    await expect(detail.getByText('source_receipt')).toBeVisible();
    await expect(detail.getByText('S3 check failed: bucket unreachable')).toBeVisible();
  });

  test('routing controls PUT the mode and the RunPod limit', async ({ page }) => {
    const captured: Captured = { puts: [], nodePosts: [], statusQueries: [], s3Queries: [] };
    routeAdminApi(page, captured);
    await page.goto('/admin');

    await expect(page.getByLabel('RunPod only')).toBeVisible({ timeout: 10_000 });
    await page.getByLabel('RunPod only').click();
    await expect
      .poll(() => captured.puts.find((put) => put.nodeRouting === 'download_only'))
      .toBeTruthy();

    await page.getByRole('button', { name: 'Paused' }).click();
    await expect
      .poll(() => captured.puts.find((put) => put.runpodMaxConcurrent === 0))
      .toBeTruthy();

    // Node use switch posts disable (click toggles the checkbox).
    await page.getByLabel('Split stems on Mac mini').click();
    await expect.poll(() => captured.nodePosts.length).toBe(1);
    expect(captured.nodePosts[0]).toContain('/api/admin/nodes/mac-mini/separation/disable');
  });

  test('shows which RunPod limit is active and when node switches do nothing', async ({ page }) => {
    const captured: Captured = { puts: [], nodePosts: [], statusQueries: [], s3Queries: [] };
    routeAdminApi(page, captured);
    let limit: number | null = null;
    let mode = 'download_only';
    await page.route('**/api/admin/settings', (route) =>
      route.fulfill({
        json: {
          ...settingsPayload(),
          nodeRouting: { value: mode, source: 'database', error: null },
          runpodMaxConcurrent: { value: limit, source: 'database', error: null },
        },
      })
    );
    await page.goto('/admin');
    const noLimit = page.getByRole('button', { name: 'No limit' });
    const paused = page.getByRole('button', { name: 'Paused' });
    await expect(noLimit).toHaveAttribute('aria-pressed', 'true');
    await expect(paused).toHaveAttribute('aria-pressed', 'false');
    await expect(page.getByText('no effect in RunPod only')).toBeVisible();

    limit = 0;
    mode = 'prefer';
    await page.getByTitle('Refresh').click();
    await expect(paused).toHaveAttribute('aria-pressed', 'true');
    await expect(noLimit).toHaveAttribute('aria-pressed', 'false');
    await expect(page.getByText('A switch applies to new work')).toBeVisible();
  });

  test('says who downloads and splits now, and warns when nothing can', async ({ page }) => {
    const captured: Captured = { puts: [], nodePosts: [], statusQueries: [], s3Queries: [] };
    routeAdminApi(page, captured);
    let online = true;
    await page.route('**/api/admin/nodes', (route) => {
      const payload = nodesPayload();
      payload.nodes[0].online = online;
      return route.fulfill({ json: payload });
    });
    let workers = 2;
    await page.route('**/api/admin/runpod', (route) => {
      if (route.request().method() === 'PUT') {
        workers = (route.request().postDataJSON() as { workersMax: number }).workersMax;
      }
      return route.fulfill({ json: runpodPayload(workers) });
    });
    await page.goto('/admin');
    const now = page.locator('section[aria-label="Right now"]');
    await expect(now.getByText('Mac mini', { exact: true })).toBeVisible();
    await expect(now.getByText('Mac mini, otherwise RunPod', { exact: true })).toBeVisible();
    await expect(page.getByText('2 allowed · 1 running now')).toBeVisible();

    online = false;
    await page.getByTitle('Refresh').click();
    await expect(now.getByText('RunPod', { exact: true })).toBeVisible();
    await expect(now.getByText('no machine is online and switched on for downloads')).toBeVisible();

    await page.getByRole('group', { name: 'RunPod workers' }).getByRole('button', { name: 'Off' }).click();
    await expect(now.getByText('RunPod is set to 0 workers')).toBeVisible();
    expect(workers).toBe(0);
  });

  test('switches downloads per machine and hides work a machine cannot do', async ({ page }) => {
    const captured: Captured = { puts: [], nodePosts: [], statusQueries: [], s3Queries: [] };
    routeAdminApi(page, captured);
    let posted = '';
    await page.route('**/api/admin/nodes/*/download/disable', (route) => {
      posted = route.request().url();
      return route.fulfill({ json: { ok: true, downloadEnabled: false } });
    });
    await page.goto('/admin');
    await page.getByLabel('Download on Mac mini').click();
    await expect.poll(() => posted).toContain('/nodes/mac-mini/download/disable');
    await expect(page.getByLabel('Download on Dell 9530')).toHaveCount(0);
  });

  test('shows a refused RunPod change and keeps the real count', async ({ page }) => {
    const captured: Captured = { puts: [], nodePosts: [], statusQueries: [], s3Queries: [] };
    routeAdminApi(page, captured);
    await page.route('**/api/admin/runpod', (route) =>
      route.request().method() === 'PUT'
        ? route.fulfill({ status: 502, json: { detail: 'RunPod answered HTTP 500' } })
        : route.fulfill({ json: runpodPayload(1) })
    );
    await page.goto('/admin');
    const workers = page.getByRole('group', { name: 'RunPod workers' });
    await workers.getByRole('button', { name: '3' }).click();
    await expect(page.getByText('RunPod answered HTTP 500')).toBeVisible();
    await expect(workers.getByRole('button', { name: '1' })).toHaveAttribute('aria-pressed', 'true');
  });

  test('ignores a slower detail response after the selected job changes', async ({ page }) => {
    const captured: Captured = { puts: [], nodePosts: [], statusQueries: [], s3Queries: [] };
    routeAdminApi(page, captured);
    let releaseSlow: (() => void) | undefined;
    const slow = new Promise<void>((resolve) => { releaseSlow = resolve; });
    await page.route(`**/api/admin/jobs/${FAILED_ID}*`, async (route) => {
      await slow;
      await route.fulfill({ json: detailPayload(false) });
    });
    await page.route(`**/api/admin/jobs/${READY_ID}*`, (route) =>
      route.fulfill({
        json: {
          ...detailPayload(false),
          job: {
            ...readyJob(),
            idempotencyKey: `${READY_ID}:0`,
            profileVersion: 1,
            inputChecksum: null,
            outputChecksums: null,
            stageTimings: {},
          },
          derivedTrackId: READY_ID,
          dispatchAttempt: { idempotencyKey: `${READY_ID}:0`, attemptPrefix: null, runpodJobId: null },
          events: [{ id: 99, event: 'ready_job_selected', detail: {}, createdAt: NOW() }],
          assignments: [],
          evidence: [],
        },
      })
    );
    await page.goto('/admin');
    await page.locator('button', { hasText: 'Broken Ballad' }).click();
    await page.locator('button', { hasText: 'Golden Take' }).click();
    const detail = page.locator('section[aria-label="Job detail"]');
    await expect(detail.getByText('ready_job_selected')).toBeVisible();
    releaseSlow?.();
    await page.waitForTimeout(150);
    await expect(detail.getByText('ready_job_selected')).toBeVisible();
    await expect(detail.getByText('runpod_dispatch_started')).toHaveCount(0);
  });

  test('preserves an unsaved RunPod limit across refreshes and saves that value', async ({ page }) => {
    const captured: Captured = { puts: [], nodePosts: [], statusQueries: [], s3Queries: [] };
    routeAdminApi(page, captured);
    await page.goto('/admin');
    const input = page.getByLabel('RunPod concurrency limit');
    await expect(input).toHaveValue('2');
    await input.fill('7');
    const refreshed = page.waitForResponse(
      (response) => response.url().endsWith('/api/admin/settings') && response.request().method() === 'GET'
    );
    await page.getByTitle('Refresh').click();
    await refreshed;
    await expect(input).toHaveValue('7');
    await page.getByRole('button', { name: 'Set limit' }).click();
    await expect.poll(() => captured.puts.at(-1)).toEqual({ runpodMaxConcurrent: 7 });
  });

  test('navigates administrator job history with limit and offset', async ({ page }) => {
    const captured: Captured = { puts: [], nodePosts: [], statusQueries: [], s3Queries: [] };
    routeAdminApi(page, captured);
    const offsets: number[] = [];
    await page.route('**/api/admin/jobs?*', (route) => {
      const url = new URL(route.request().url());
      const offset = Number(url.searchParams.get('offset') ?? '0');
      offsets.push(offset);
      return route.fulfill({
        json: {
          jobs: [offset === 0 ? failedJob() : readyJob()],
          total: 121,
          limit: 50,
          offset,
          counts: { failed: 1, ready: 1 },
        },
      });
    });
    await page.goto('/admin');
    await page.getByRole('button', { name: 'Next page' }).click();
    await expect.poll(() => offsets.at(-1)).toBe(50);
    await expect(page.locator('button', { hasText: 'Golden Take' })).toBeVisible();
    await page.getByRole('button', { name: 'Previous page' }).click();
    await expect.poll(() => offsets.at(-1)).toBe(0);
  });

  test('surfaces node toggle failures and keeps confirmed node state', async ({ page }) => {
    const captured: Captured = { puts: [], nodePosts: [], statusQueries: [], s3Queries: [] };
    routeAdminApi(page, captured);
    await page.route('**/api/admin/nodes/mac-mini/separation/disable', (route) =>
      route.fulfill({ status: 500, json: { detail: 'database is read-only' } })
    );
    await page.goto('/admin');
    const checkbox = page.getByLabel('Split stems on Mac mini');
    await expect(checkbox).toBeChecked();
    await checkbox.click();
    await expect(page.getByText('database is read-only')).toBeVisible();
    await expect(page.getByLabel('Split stems on Mac mini')).toBeChecked();
  });

  test('preserves one node error while another node is changed', async ({ page }) => {
    test.setTimeout(20_000);
    const captured: Captured = { puts: [], nodePosts: [], statusQueries: [], s3Queries: [] };
    routeAdminApi(page, captured);
    await page.route('**/api/admin/nodes/mac-mini/separation/disable', (route) =>
      route.fulfill({ status: 500, json: { detail: 'Mac maintenance refusal' } })
    );
    await page.goto('/admin');
    await page.getByLabel('Split stems on Mac mini').click();
    await expect(page.getByText('Mac maintenance refusal')).toBeVisible({ timeout: 5000 });
    await Promise.all([
      page.waitForResponse((response) => response.url().includes('/nodes/dell-9530/separation/enable')),
      page.getByLabel('Split stems on Dell 9530').click(),
    ]);
    await expect(page.getByText('Mac maintenance refusal')).toBeVisible({ timeout: 5000 });
    await expect(page.getByLabel('Split stems on Mac mini')).toBeChecked();
  });

  test('aborts a hung settings request at the refresh timeout', async ({ page }) => {
    const captured: Captured = { puts: [], nodePosts: [], statusQueries: [], s3Queries: [] };
    routeAdminApi(page, captured);
    await page.route('**/api/admin/settings', async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 30_000));
      await route.fulfill({ json: settingsPayload() }).catch(() => undefined);
    });
    await page.goto('/admin');
    // Jobs and nodes must render when the shared controller aborts settings
    // at 10 s, not wait for this route's 30 s response. The margin between
    // the abort and this deadline is wide on purpose: a 0.5 s margin failed
    // under full-suite load.
    await expect(page.locator('button', { hasText: 'Broken Ballad' })).toBeVisible({ timeout: 20_000 });
  });

  test('distinguishes an unknown job from an unavailable admin network', async ({ page }) => {
    const captured: Captured = { puts: [], nodePosts: [], statusQueries: [], s3Queries: [] };
    routeAdminApi(page, captured);
    await page.route(`**/api/admin/jobs/${FAILED_ID}*`, (route) =>
      route.fulfill({ status: 404, json: { detail: 'Job not found' } })
    );
    await page.goto('/admin');
    await page.locator('button', { hasText: 'Broken Ballad' }).click();
    await expect(page.locator('section[aria-label="Job detail"]').getByText('Job not found')).toBeVisible();
    await expect(page.getByText('The admin API is not reachable from this network.')).toHaveCount(0);
  });

  test('offers splitting as an administrator status filter', async ({ page }) => {
    const captured: Captured = { puts: [], nodePosts: [], statusQueries: [], s3Queries: [] };
    routeAdminApi(page, captured);
    await page.goto('/admin');
    await expect(page.getByLabel('Filter').locator('option[value="splitting"]')).toHaveCount(1);
  });

  test('retries and dismisses failed jobs from their rows', async ({ page }) => {
    const captured: Captured = { puts: [], nodePosts: [], statusQueries: [], s3Queries: [] };
    routeAdminApi(page, captured);
    const actions: string[] = [];
    await page.route(`**/api/admin/jobs/${FAILED_ID}/retry`, (route) => {
      actions.push('retry');
      return route.fulfill({ json: { status: 'pending', resumeStage: 'pending', attempt: 3 } });
    });
    await page.route(`**/api/admin/jobs/${FAILED_ID}/dismiss`, (route) => {
      actions.push('dismiss');
      return route.fulfill({ json: { ok: true, status: 'failed', dismissedAt: NOW() } });
    });
    await page.goto('/admin');
    await page.getByRole('button', { name: 'Retry', exact: true }).first().click();
    await expect.poll(() => actions).toContain('retry');
    await page.getByRole('button', { name: 'Dismiss', exact: true }).first().click();
    await expect.poll(() => actions).toEqual(['retry', 'dismiss']);
  });

  test('shows a link resubmission and selects the new job', async ({ page }) => {
    const captured: Captured = { puts: [], nodePosts: [], statusQueries: [], s3Queries: [] };
    routeAdminApi(page, captured);
    let resubmitted = false;
    await page.route(`**/api/admin/jobs/${FAILED_ID}/retry`, (route) => {
      resubmitted = true;
      return route.fulfill({
        json: {
          status: 'resubmitted',
          resumeStage: 'pending',
          attempt: 0,
          action: 'resubmitted',
          newJobId: READY_ID,
        },
      });
    });
    await page.route('**/api/admin/jobs?*', (route) => {
      const url = new URL(route.request().url());
      if (url.searchParams.get('dismissed') === 'only') {
        return route.fulfill({
          json: {
            jobs: resubmitted ? [{ ...failedJob(), dismissedAt: NOW() }] : [],
            total: resubmitted ? 1 : 0,
            limit: 50,
            offset: 0,
            counts: {},
            dismissedCount: resubmitted ? 1 : 0,
          },
        });
      }
      return route.fulfill({
        json: {
          jobs: resubmitted ? [readyJob()] : [failedJob(), readyJob()],
          total: resubmitted ? 1 : 2,
          limit: 50,
          offset: 0,
          counts: resubmitted ? { ready: 1 } : { failed: 1, ready: 1 },
          dismissedCount: resubmitted ? 1 : 0,
        },
      });
    });
    await page.route(`**/api/admin/jobs/${READY_ID}*`, (route) =>
      route.fulfill({
        json: {
          ...detailPayload(false),
          job: {
            ...readyJob(),
            idempotencyKey: `${READY_ID}:0`,
            profileVersion: 1,
            inputChecksum: null,
            outputChecksums: null,
            stageTimings: {},
          },
          derivedTrackId: READY_ID,
          dispatchAttempt: { idempotencyKey: `${READY_ID}:0`, attemptPrefix: null, runpodJobId: null },
          events: [{ id: 100, event: 'ready_job_selected', detail: {}, createdAt: NOW() }],
          assignments: [],
          track: null,
          evidence: [],
        },
      })
    );
    await page.goto('/admin');
    await page.getByRole('button', { name: 'Retry', exact: true }).first().click();
    await expect(page.getByText('Resubmitted as a new job')).toBeVisible();
    await page.getByTitle('Refresh').click();
    await expect(page.getByText('Resubmitted as a new job')).toBeVisible();
    await page.getByRole('button', { name: `New job ${READY_ID.slice(0, 8)}` }).click();
    await expect(page.getByText('ready_job_selected')).toBeVisible();
    await page.getByLabel('Dismissed jobs').selectOption('only');
    await expect(page.locator('button', { hasText: 'Broken Ballad' })).toBeVisible();
  });

  test('shows action refusals next to the row and detail, including unknown ids', async ({ page }) => {
    const captured: Captured = { puts: [], nodePosts: [], statusQueries: [], s3Queries: [] };
    routeAdminApi(page, captured);
    let status = 409;
    let detail = 'The upload source no longer exists locally or in S3';
    await page.route(`**/api/admin/jobs/${FAILED_ID}/retry`, (route) =>
      route.fulfill({ status, json: { detail } })
    );
    await page.route(`**/api/admin/jobs/${FAILED_ID}/dismiss`, (route) =>
      route.fulfill({ status: 409, json: { detail: 'The job is already dismissed' } })
    );
    await page.goto('/admin');
    await page.getByRole('button', { name: 'Retry', exact: true }).first().click();
    await expect(page.getByText('The upload source no longer exists locally or in S3').first()).toBeVisible();
    await page.getByRole('button', { name: 'Dismiss', exact: true }).first().click();
    await expect(page.getByText('The job is already dismissed').first()).toBeVisible();

    await page.locator('button', { hasText: 'Broken Ballad' }).click();
    const jobDetail = page.locator('section[aria-label="Job detail"]');
    await jobDetail.getByRole('button', { name: 'Retry', exact: true }).click();
    await expect(jobDetail.getByText('The upload source no longer exists locally or in S3')).toBeVisible();
    status = 404;
    detail = 'Job not found';
    await jobDetail.getByRole('button', { name: 'Retry', exact: true }).click();
    await expect(jobDetail.getByText('Job not found')).toBeVisible();
    await expect(page.getByText('The admin API is not reachable from this network.')).toHaveCount(0);
  });

  test('shows dismissed jobs with exactly Restore and Restore and retry, and restores them', async ({
    page,
  }) => {
    const captured: Captured = { puts: [], nodePosts: [], statusQueries: [], s3Queries: [] };
    routeAdminApi(page, captured);
    await page.route('**/api/admin/jobs?*', (route) =>
      route.fulfill({
        json: {
          jobs: [{ ...failedJob(), dismissedAt: minutesAgo(1) }],
          total: 1,
          limit: 50,
          offset: 0,
          counts: {},
          dismissedCount: 1,
        },
      })
    );
    let restored = false;
    await page.route(`**/api/admin/jobs/${FAILED_ID}/restore`, (route) => {
      restored = true;
      return route.fulfill({ json: { ok: true, status: 'failed', dismissedAt: null } });
    });
    await page.goto('/admin');
    await page.getByLabel('Dismissed jobs').selectOption('only');
    // G7/G8: a dismissed job offers exactly Restore and Restore and retry —
    // no plain Retry, and no bulk buttons over a dismissed-only list.
    const jobsSection = page.locator('section[aria-label="Jobs"]');
    await expect(jobsSection.getByRole('button', { name: 'Restore', exact: true })).toHaveCount(1);
    await expect(jobsSection.getByRole('button', { name: 'Restore and retry' })).toHaveCount(1);
    await expect(jobsSection.getByRole('button', { name: 'Retry', exact: true })).toHaveCount(0);
    await expect(jobsSection.getByRole('button', { name: /Retry all failed/ })).toHaveCount(0);
    await jobsSection.getByRole('button', { name: 'Restore', exact: true }).click();
    await expect.poll(() => restored).toBe(true);
  });

  test('Restore and retry posts /retry?restore=true for a dismissed job', async ({ page }) => {
    const captured: Captured = { puts: [], nodePosts: [], statusQueries: [], s3Queries: [] };
    routeAdminApi(page, captured);
    await page.route('**/api/admin/jobs?*', (route) =>
      route.fulfill({
        json: {
          jobs: [{ ...failedJob(), dismissedAt: minutesAgo(1) }],
          total: 1,
          limit: 50,
          offset: 0,
          counts: {},
          dismissedCount: 1,
        },
      })
    );
    await page.route(`**/api/admin/jobs/${FAILED_ID}`, (route) =>
      route.fulfill({
        json: { ...detailPayload(false), job: { ...failedJob(), dismissedAt: minutesAgo(1) } },
      })
    );
    const retryRequests: Array<{ url: string; method: string }> = [];
    await page.route(`**/api/admin/jobs/${FAILED_ID}/retry*`, (route) => {
      retryRequests.push({ url: route.request().url(), method: route.request().method() });
      return route.fulfill({
        json: { status: 'pending', resumeStage: 'pending', attempt: 3, action: 'retried' },
      });
    });
    await page.goto('/admin');
    await page.getByLabel('Dismissed jobs').selectOption('only');

    // The dismissed job's trace shows the same two buttons, still no Retry.
    await page.locator('button', { hasText: 'Broken Ballad' }).click();
    const detail = page.locator('section[aria-label="Job detail"]');
    await expect(detail.getByRole('button', { name: 'Restore and retry' })).toBeVisible();
    await expect(detail.getByRole('button', { name: 'Retry', exact: true })).toHaveCount(0);

    await page
      .locator('section[aria-label="Jobs"]')
      .getByRole('button', { name: 'Restore and retry' })
      .click();
    await expect.poll(() => retryRequests).toHaveLength(1);
    expect(retryRequests[0].method).toBe('POST');
    expect(retryRequests[0].url).toContain(`/api/admin/jobs/${FAILED_ID}/retry?restore=true`);
  });

  test('Retry all failed and bulk retry act only on the active list', async ({ page }) => {
    const captured: Captured = { puts: [], nodePosts: [], statusQueries: [], s3Queries: [] };
    routeAdminApi(page, captured);
    const dismissedFailure = {
      ...failedJob(),
      jobId: SECOND_FAILED_ID,
      title: 'Dismissed failure',
      dismissedAt: minutesAgo(1),
    };
    await page.route('**/api/admin/jobs?*', (route) => {
      const view = new URL(route.request().url()).searchParams.get('dismissed');
      const jobs =
        view === 'only'
          ? [dismissedFailure]
          : view === 'include'
            ? [failedJob(), dismissedFailure, readyJob()]
            : [failedJob(), readyJob()];
      return route.fulfill({
        json: {
          jobs,
          total: jobs.length,
          limit: 50,
          offset: 0,
          counts: view === 'only' ? {} : { failed: 2, ready: 1 },
          dismissedCount: 1,
        },
      });
    });
    const bulkBodies: Array<{ action: string; jobIds: string[] }> = [];
    await page.route('**/api/admin/jobs/bulk', (route) => {
      bulkBodies.push(route.request().postDataJSON() as { action: string; jobIds: string[] });
      return route.fulfill({ json: [{ jobId: FAILED_ID, ok: true, resumeStage: 'pending' }] });
    });
    page.on('dialog', (dialog) => void dialog.accept());
    await page.goto('/admin');

    // Include-dismissed shows one active and one dismissed failure; the bulk
    // count and the request cover only the active one.
    await page.getByLabel('Dismissed jobs').selectOption('include');
    await expect(page.getByRole('button', { name: 'Retry all failed (1)' })).toBeVisible();
    await page.getByRole('button', { name: 'Retry all failed (1)' }).click();
    await expect.poll(() => bulkBodies).toHaveLength(1);
    expect(bulkBodies[0].action).toBe('retry');
    expect(bulkBodies[0].jobIds).toEqual([FAILED_ID]);

    // A dismissed-only list has no active failures, so no bulk buttons.
    await page.getByLabel('Dismissed jobs').selectOption('only');
    await expect(page.getByRole('button', { name: /Retry all failed/ })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /Dismiss all failed/ })).toHaveCount(0);
  });

  test('confirms both bulk actions and shows per-job result summaries', async ({ page }) => {
    const captured: Captured = { puts: [], nodePosts: [], statusQueries: [], s3Queries: [] };
    routeAdminApi(page, captured);
    await page.route('**/api/admin/jobs?*', (route) =>
      route.fulfill({
        json: {
          jobs: [failedJob(), { ...failedJob(), jobId: SECOND_FAILED_ID, title: 'Second failure' }],
          total: 2,
          limit: 50,
          offset: 0,
          counts: { failed: 2 },
          dismissedCount: 0,
        },
      })
    );
    await page.route('**/api/admin/jobs/bulk', async (route) => {
      const body = route.request().postDataJSON() as { action: string; jobIds: string[] };
      expect(body.jobIds).toHaveLength(2);
      return route.fulfill({
        json: [
          { jobId: FAILED_ID, ok: true, resumeStage: body.action === 'retry' ? 'pending' : null },
          { jobId: SECOND_FAILED_ID, ok: false, reason: 'source missing' },
        ],
      });
    });
    const confirmations: string[] = [];
    page.on('dialog', async (dialog) => {
      confirmations.push(dialog.message());
      await dialog.accept();
    });
    await page.goto('/admin');
    await page.getByRole('button', { name: 'Retry all failed (2)' }).click();
    await expect(page.getByText('source missing').first()).toBeVisible();
    await expect(page.getByText('ok (pending)').first()).toBeVisible();
    await page.getByRole('button', { name: 'Dismiss all failed (2)' }).click();
    await expect.poll(() => confirmations).toEqual(['Retry 2 failed jobs?', 'Dismiss 2 failed jobs?']);
  });

  test('removes and restores library tracks and surfaces refusals', async ({ page }) => {
    const captured: Captured = { puts: [], nodePosts: [], statusQueries: [], s3Queries: [] };
    routeAdminApi(page, captured);
    let deletedAt: string | null = null;
    await page.route('**/api/admin/tracks?*', (route) =>
      route.fulfill({ json: { tracks: [{ ...trackPayload(), deletedAt }] } })
    );
    await page.route(`**/api/admin/tracks/${TRACK_ID}/remove`, (route) => {
      deletedAt = NOW();
      return route.fulfill({ json: { ok: true, deletedAt } });
    });
    await page.route(`**/api/admin/tracks/${TRACK_ID}/restore`, (route) => {
      deletedAt = null;
      return route.fulfill({ json: { ok: true, deletedAt: null } });
    });
    await page.goto('/admin');
    const library = page.locator('section[aria-label="Library"]');
    await library.getByRole('button', { name: 'Remove from library' }).click();
    await expect.poll(() => deletedAt).not.toBeNull();
    await library.getByRole('button', { name: 'Restore', exact: true }).click();
    await expect.poll(() => deletedAt).toBeNull();
    await page.unroute(`**/api/admin/tracks/${TRACK_ID}/remove`);
    await page.route(`**/api/admin/tracks/${TRACK_ID}/remove`, (route) =>
      route.fulfill({ status: 409, json: { detail: 'Track is already removed' } })
    );
    await library.getByRole('button', { name: 'Remove from library' }).click();
    await expect(library.getByText('Track is already removed')).toBeVisible();
  });

  test('keeps the newest ready duplicate and shows per-item cleanup results', async ({ page }) => {
    const captured: Captured = { puts: [], nodePosts: [], statusQueries: [], s3Queries: [] };
    routeAdminApi(page, captured);
    await page.route('**/api/admin/duplicates', (route) =>
      route.fulfill({
        json: {
          groups: [{
            groupId: 'g1',
            identity: 'checksum:abc',
            jobs: [{ id: FAILED_ID, kind: 'job', status: 'failed', title: 'Duplicate', artist: 'A', createdAt: NOW(), trackId: null }],
            tracks: [
              { id: TRACK_ID, kind: 'track', status: 'ready', title: 'Good', artist: 'A', createdAt: NOW(), trackId: TRACK_ID },
              { id: 'old-track', kind: 'track', status: 'ready', title: 'Old', artist: 'A', createdAt: minutesAgo(1), trackId: 'old-track' },
            ],
            keeperTrackId: TRACK_ID,
          }],
        },
      })
    );
    await page.route('**/api/admin/duplicates/action', async (route) => {
      const body = route.request().postDataJSON() as { action: string; keeperTrackId: string };
      expect(body.action).toBe('keep');
      expect(body.keeperTrackId).toBe(TRACK_ID);
      return route.fulfill({ json: [
        { itemId: FAILED_ID, kind: 'job', ok: true },
        { itemId: 'old-track', kind: 'track', ok: true },
      ] });
    });
    await page.goto('/admin');
    const duplicates = page.locator('section[aria-label="Duplicates"]');
    await expect(duplicates.getByText('Good — A', { exact: true })).toBeVisible();
    await expect(duplicates.getByText('Same file', { exact: true })).toBeVisible();
    await expect(duplicates).not.toContainText('checksum:');
    await expect(duplicates).not.toContainText('abc');
    await duplicates.getByRole('button', { name: 'Keep the good one, clear the rest' }).click();
    await expect(duplicates.getByText(`job ${FAILED_ID.slice(0, 8)}: ok`)).toBeVisible();
    await expect(duplicates.getByText('track old-trac: ok')).toBeVisible();
  });

  test('does not show a lone published song as a duplicate', async ({ page }) => {
    const captured: Captured = { puts: [], nodePosts: [], statusQueries: [], s3Queries: [] };
    routeAdminApi(page, captured);
    await page.route('**/api/admin/duplicates', (route) =>
      route.fulfill({ json: { groups: [] } })
    );
    await page.goto('/admin');
    const duplicates = page.locator('section[aria-label="Duplicates"]');
    await expect(duplicates.getByText('No duplicate jobs or tracks.')).toBeVisible();
    await expect(duplicates).not.toContainText('Published Song');
    await expect(duplicates).not.toContainText('Golden Take');
    await expect(duplicates.getByRole('button', { name: 'Keep the good one, clear the rest' })).toHaveCount(0);
  });

  test('offers dismiss failed for a duplicate group with no keeper', async ({ page }) => {
    const captured: Captured = { puts: [], nodePosts: [], statusQueries: [], s3Queries: [] };
    routeAdminApi(page, captured);
    await page.route('**/api/admin/duplicates', (route) =>
      route.fulfill({
        json: {
          groups: [{
            groupId: 'g2',
            identity: 'youtube:dQw4w9WgXcQ',
            jobs: [{ id: FAILED_ID, kind: 'job', status: 'failed', title: 'Duplicate', artist: 'A', createdAt: NOW(), trackId: null }],
            tracks: [],
            keeperTrackId: null,
          }],
        },
      })
    );
    await page.route('**/api/admin/duplicates/action', async (route) => {
      const body = route.request().postDataJSON() as { action: string };
      expect(body.action).toBe('dismiss_failed');
      return route.fulfill({ json: [{ itemId: FAILED_ID, kind: 'job', ok: true }] });
    });
    await page.goto('/admin');
    const duplicates = page.locator('section[aria-label="Duplicates"]');
    await expect(duplicates.getByText('Same YouTube video', { exact: true })).toBeVisible();
    await expect(duplicates).not.toContainText('youtube:');
    await duplicates.getByRole('button', { name: 'Dismiss failed', exact: true }).click();
    await expect(duplicates.getByText(`job ${FAILED_ID.slice(0, 8)}: ok`)).toBeVisible();
  });

  test('says so plainly when the admin API answers 404 off the Tailscale network', async ({
    page,
  }) => {
    await page.route('**/api/admin/**', (route) =>
      route.fulfill({ status: 404, json: { detail: 'Not Found' } })
    );
    await page.goto('/admin');
    await expect(
      page.getByText('The admin API is not reachable from this network.')
    ).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText('Connect to Tailscale and refresh.')).toBeVisible();
  });

  test('renders a null dispatch identity without a page error', async ({ page }) => {
    const captured: Captured = { puts: [], nodePosts: [], statusQueries: [], s3Queries: [] };
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    routeAdminApi(page, captured);
    await page.route('**/api/admin/jobs/*', (route) =>
      route.fulfill({
        json: {
          ...detailPayload(false),
          dispatchAttempt: { idempotencyKey: null, attemptPrefix: null, runpodJobId: null },
        },
      })
    );
    await page.goto('/admin');
    await page.locator('button', { hasText: 'Broken Ballad' }).click();

    const detail = page.locator('section[aria-label="Job detail"]');
    await expect(detail).toContainText('attempt key unknown / legacy');
    await expect(detail.getByText('runpod_dispatch_started')).toBeVisible();
    expect(pageErrors).toEqual([]);
  });

  test('renders a job with no events, assignments, track or evidence', async ({ page }) => {
    const captured: Captured = { puts: [], nodePosts: [], statusQueries: [], s3Queries: [] };
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    routeAdminApi(page, captured);
    await page.route('**/api/admin/jobs/*', (route) =>
      route.fulfill({
        json: { ...detailPayload(false), events: [], assignments: [], track: null, evidence: [] },
      })
    );
    await page.goto('/admin');
    await page.locator('button', { hasText: 'Broken Ballad' }).click();

    const detail = page.locator('section[aria-label="Job detail"]');
    await expect(detail.getByText('No job events recorded.')).toBeVisible();
    await expect(detail.getByText('No node assignments.')).toBeVisible();
    await expect(detail.getByText('No track row.')).toBeVisible();
    await expect(detail.getByText('No evidence checks recorded.')).toBeVisible();
    expect(pageErrors).toEqual([]);
  });

  test('renders an evidence item of every status', async ({ page }) => {
    const captured: Captured = { puts: [], nodePosts: [], statusQueries: [], s3Queries: [] };
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    routeAdminApi(page, captured);
    const statuses = ['ok', 'missing', 'mismatch', 'not_yet', 'unknown'] as const;
    await page.route('**/api/admin/jobs/*', (route) =>
      route.fulfill({
        json: {
          ...detailPayload(false),
          evidence: statuses.map((status) => ({
            stage: 'dispatched',
            name: `evidence_${status}`,
            expected: `expected ${status}`,
            observed: `observed ${status}`,
            proof: 'mocked evidence',
            checkedAt: NOW(),
            status,
          })),
        },
      })
    );
    await page.goto('/admin');
    await page.locator('button', { hasText: 'Broken Ballad' }).click();

    const detail = page.locator('section[aria-label="Job detail"]');
    for (const status of statuses) {
      await expect(detail.getByText(`evidence_${status}`)).toBeVisible();
      await expect(detail.getByText(`dispatched · ${status}`, { exact: true })).toBeVisible();
    }
    expect(pageErrors).toEqual([]);
  });
});
