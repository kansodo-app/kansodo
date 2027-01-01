// @vitest-environment node
import { beforeEach, expect, it, vi } from 'vitest';
import { api, type PersonalToken } from '../../src/shared/api';
import { defaultPreferences } from '../../src/shared/contracts';
import { keycloak } from '../../src/shared/auth';
import {
  ConflictError,
  ReauthenticationRequired,
  SessionExpiredError,
} from '../../src/shared/errors';
import { deferred } from './setup';
import { emptyPage, occurrence, task } from './tasks';

vi.mock('../../src/shared/auth', () => ({
  keycloak: {
    token: 'access-token',
    updateToken: vi.fn(),
    clearToken: vi.fn(),
  },
}));

const fetch = vi.fn();

beforeEach(() => {
  vi.stubGlobal('fetch', fetch);
  vi.resetAllMocks();
  keycloak.token = 'access-token';
  vi.mocked(keycloak.updateToken).mockResolvedValue(false);
});

it('refreshes the access token and sends it to the API', async () => {
  vi.mocked(keycloak.updateToken).mockImplementationOnce(async () => {
    keycloak.token = 'refreshed-token';
    return true;
  });
  fetch.mockResolvedValue(Response.json(emptyPage));
  await expect(api.list()).resolves.toEqual(emptyPage);
  expect(keycloak.updateToken).toHaveBeenCalledWith(30);
  expect(fetch).toHaveBeenCalledWith(
    `${import.meta.env.KANSODO_API_URL.replace(/\/$/, '')}/api/tasks`,
    expect.objectContaining({
      headers: { Authorization: 'Bearer refreshed-token' },
    }),
  );
});

it('explains how to shorten an oversized submission even for a plain proxy response', async () => {
  fetch.mockResolvedValue(new Response('Too large', { status: 413 }));
  await expect(api.updateAccount({ first_name: 'Alex' })).rejects.toThrow(
    "There's too much information to save. Shorten your text and try again.",
  );
});

it('preserves repeated filters, search, pagination and sort in task requests', async () => {
  fetch.mockResolvedValue(Response.json(emptyPage));
  await api.list(undefined, {
    workspace_id: 'work',
    page: 2,
    page_size: 25,
    view: 'all',
    status: 'open',
    query: 'tea & descriptions',
    sort: 'due',
    tag_ids: ['home', 'work'],
    task_type: 'all',
    tag_match: 'all',
    priority: ['high', 'medium'],
    due: undefined,
  });
  const url = new URL(fetch.mock.calls[0][0], 'https://app.example.test');
  expect(url.searchParams.getAll('tag_ids')).toEqual(['home', 'work']);
  expect(url.searchParams.getAll('priority')).toEqual(['high', 'medium']);
  url.searchParams.delete('tag_ids');
  url.searchParams.delete('priority');
  expect(Object.fromEntries(url.searchParams)).toEqual({
    tag_match: 'all',
    workspace_id: 'work',
    task_type: 'all',
    page: '2',
    page_size: '25',
    view: 'all',
    status: 'open',
    query: 'tea & descriptions',
    sort: 'due',
  });
});

it.each([
  ['refresh failed', 'session has expired', 1],
  ['token disappeared', 'Please sign in', 0],
] as const)('does not send a request when %s', async (reason, message, clears) => {
  if (reason === 'refresh failed')
    vi.mocked(keycloak.updateToken).mockRejectedValue(new Error('Expired'));
  else keycloak.token = undefined;
  await expect(api.list()).rejects.toThrow(message);
  expect(keycloak.clearToken).toHaveBeenCalledTimes(clears);
  expect(fetch).not.toHaveBeenCalled();
});

it('does not refresh or send an already cancelled request', async () => {
  await expect(api.list(AbortSignal.abort())).rejects.toMatchObject({ name: 'AbortError' });
  expect(keycloak.updateToken).not.toHaveBeenCalled();
  expect(keycloak.clearToken).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});

it('cancelling one request during a shared refresh leaves the other signed in', async () => {
  const refresh = deferred<boolean>();
  vi.mocked(keycloak.updateToken).mockReturnValue(refresh.promise);
  fetch.mockResolvedValue(new Response('[]'));
  const caller = new AbortController();
  const cancelled = api.list(caller.signal);
  const remaining = api.workspaces();
  caller.abort();
  await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });
  expect(fetch).not.toHaveBeenCalled();

  keycloak.token = 'new-token';
  refresh.resolve(true);
  await expect(remaining).resolves.toEqual([]);
  expect(fetch).toHaveBeenCalledExactlyOnceWith(
    expect.stringMatching(/\/api\/workspaces$/),
    expect.objectContaining({ headers: { Authorization: 'Bearer new-token' } }),
  );
  expect(keycloak.clearToken).not.toHaveBeenCalled();
});

it.each([
  {
    action: 'editing a description that another device may have updated',
    source: task,
    changes: { description: 'New notes' },
    undoId: 'action',
    params: { workspace_id: 'personal', expected_updated_at: task.updated_at, undo_id: 'action' },
  },
  {
    action: 'replacing the complete set of tags',
    source: task,
    changes: { tag_ids: ['work'] },
    undoId: undefined,
    params: { workspace_id: 'personal', expected_updated_at: task.updated_at },
  },
  {
    action: 'moving a task',
    source: task,
    changes: { workspace_id: 'work' },
    undoId: undefined,
    params: { workspace_id: 'personal' },
  },
  {
    action: 'moving a task and clearing a deadline another tab may have added a reminder to',
    source: task,
    changes: { workspace_id: 'work', due_date: null },
    undoId: undefined,
    params: { workspace_id: 'personal', expected_updated_at: task.updated_at },
  },
  {
    action: 'changing the time before a newly added reminder has loaded',
    source: { ...task, due_time: '10:00' },
    changes: { due_time: '11:00' },
    undoId: 'action',
    params: { workspace_id: 'personal', expected_updated_at: task.updated_at, undo_id: 'action' },
  },
  {
    action: 'changing a deadline that reschedules an at-due-time reminder',
    source: { ...task, due_time: '10:00', reminder: 0 },
    changes: { due_time: '11:00' },
    undoId: 'action',
    params: { workspace_id: 'personal', expected_updated_at: task.updated_at, undo_id: 'action' },
  },
  {
    action: 'clearing a reminder from a potentially stale list',
    source: task,
    changes: { reminder: null },
    undoId: 'action',
    params: { workspace_id: 'personal', expected_updated_at: task.updated_at, undo_id: 'action' },
  },
  {
    action: 'completing a task with undo',
    source: task,
    changes: { completed: true },
    undoId: 'action',
    params: { workspace_id: 'personal', expected_updated_at: task.updated_at, undo_id: 'action' },
  },
  {
    action: 'editing an occurrence whose ID may be reused after a skip',
    source: occurrence,
    changes: { title: 'Just this time' },
    undoId: undefined,
    params: { workspace_id: 'personal', expected_updated_at: occurrence.updated_at },
  },
  {
    action: 'converting a one-off task into a series',
    source: task,
    changes: { recurrence: occurrence.recurrence },
    undoId: 'action',
    params: { workspace_id: 'personal', expected_updated_at: task.updated_at, undo_id: 'action' },
  },
])('sends the correct edit guards when $action', async ({ source, changes, undoId, params }) => {
  fetch.mockResolvedValue(Response.json({ ...source, ...changes }));
  await api.update(source, changes, undoId);
  const [path, init] = fetch.mock.calls[0];
  const url = new URL(path, 'https://app.example.test');
  expect(url.pathname).toMatch(/\/api\/tasks\/task$/);
  expect(Object.fromEntries(url.searchParams)).toEqual(params);
  expect(init.method).toBe('PATCH');
  expect(init.headers['Content-Type']).toBe('application/json');
  expect(JSON.parse(init.body)).toEqual(changes);
});

const newTask = { title: 'Send once', description: '', due_date: null, priority: 'low' } as const;

it('sends the creation undo ID separately from the task fields', async () => {
  fetch.mockResolvedValue(Response.json(task));
  await api.create(newTask, 'action');
  const [path, init] = fetch.mock.calls[0];
  expect(path).toMatch(/\/api\/tasks\?undo_id=action$/);
  expect(JSON.parse(init.body)).toEqual(newTask);
});

it('clears a session when the API rejects its access token', async () => {
  fetch.mockResolvedValue(new Response('', { status: 401 }));
  await expect(api.list()).rejects.toBeInstanceOf(SessionExpiredError);
  expect(keycloak.clearToken).toHaveBeenCalledOnce();
});

it('keeps a rate-limited request signed in and does not replay the write', async () => {
  const detail = 'Too many requests. Please try again later.';
  fetch.mockResolvedValue(Response.json({ detail }, { status: 429 }));
  await expect(api.create(newTask)).rejects.toThrow(detail);
  expect(fetch).toHaveBeenCalledOnce();
  expect(keycloak.clearToken).not.toHaveBeenCalled();
});

it('surfaces an API error and handles empty deletion responses', async () => {
  fetch
    .mockResolvedValueOnce(
      Response.json({ detail: "We couldn't find your task." }, { status: 404 }),
    )
    .mockResolvedValueOnce(new Response(null, { status: 204 }));
  await expect(api.remove({ ...task, id: 'missing' })).rejects.toThrow(
    "We couldn't find your task.",
  );
  await expect(api.remove(task)).resolves.toBeUndefined();
  const [path, init] = fetch.mock.lastCall!;
  const url = new URL(path, 'https://app.example.test');
  expect(url.searchParams.get('workspace_id')).toBe('personal');
  expect(url.searchParams.get('expected_updated_at')).toBe(task.updated_at);
  expect(init.method).toBe('DELETE');
  expect(keycloak.clearToken).not.toHaveBeenCalled();
});

it('does not treat a malformed success response as saved data or a rejected session', async () => {
  fetch.mockResolvedValue(new Response('<html>Proxy error</html>', { status: 200 }));
  await expect(api.savePreferences({ theme: 'dark' })).rejects.toThrow(
    "We couldn't reach Kansodo. Check your connection.",
  );
  expect(fetch).toHaveBeenCalledOnce();
  expect(keycloak.clearToken).not.toHaveBeenCalled();
});

it('keeps history filters but limits the request to the selected day and hour', async () => {
  fetch.mockResolvedValue(Response.json({ total: 0, items: [], page: 2, page_size: 25 }));
  const query =
    'workspace_id=work&priority=high&priority=medium&status=completed&hour_index=2' +
    '&start=2026-10-01&end=2026-11-30&page=1&kind=all';
  await api.completions(query, '2026-11-01', 2, new AbortController().signal);
  const url = new URL(fetch.mock.calls[0][0], 'https://app.example.test');
  expect(url.pathname).toMatch(/\/api\/task-history$/);
  expect(url.searchParams.getAll('priority')).toEqual(['high', 'medium']);
  url.searchParams.delete('priority');
  const expected = {
    workspace_id: 'work',
    status: 'completed',
    hour_index: '2',
    start: '2026-11-01',
    end: '2026-11-01',
    page: '2',
    compact: 'true',
    kind: 'completed',
  };
  expect(url.searchParams.size).toBe(Object.keys(expected).length);
  expect(Object.fromEntries(url.searchParams)).toEqual(expected);
});

it.each([
  ['loading tasks', () => api.list()],
  ['creating a task', () => api.create(newTask)],
] as const)(
  'reports connection loss while %s without replaying the request',
  async (_, request) => {
    fetch.mockRejectedValue(new TypeError('Failed to fetch'));
    await expect(request()).rejects.toThrow("We couldn't reach Kansodo. Check your connection.");
    expect(fetch).toHaveBeenCalledOnce();
    expect(keycloak.clearToken).not.toHaveBeenCalled();
  },
);

function controlledAbort(reason: 'cancel' | 'timeout') {
  const caller = new AbortController();
  const deadline = new AbortController();
  vi.spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal);
  return {
    signal: caller.signal,
    abort() {
      if (reason === 'cancel') caller.abort();
      else deadline.abort(new DOMException('Timed out', 'TimeoutError'));
      return (reason === 'cancel' ? caller : deadline).signal.reason;
    },
    async expectFailure(request: Promise<unknown>) {
      if (reason === 'cancel') await expect(request).rejects.toMatchObject({ name: 'AbortError' });
      else await expect(request).rejects.toThrow('Check your connection');
      expect(keycloak.clearToken).not.toHaveBeenCalled();
    },
  };
}

it.each([
  ['timeout', 200],
  ['timeout', 503],
  ['cancel', 200],
  ['cancel', 503],
] as const)('handles %s while reading a %s response body', async (reason, status) => {
  const { signal, abort, expectFailure } = controlledAbort(reason);
  const response = new Response('{}', { status });
  vi.spyOn(response, 'json').mockImplementation(async () => {
    throw abort();
  });
  fetch.mockResolvedValue(response);
  await expectFailure(api.list(reason === 'cancel' ? signal : undefined));
  expect(response.json).toHaveBeenCalledOnce();
});

it.each(['cancel', 'timeout'] as const)(
  'settles promptly on %s during a stalled token refresh',
  async (reason) => {
    const { promise, reject: failRefresh } = deferred<boolean>();
    vi.mocked(keycloak.updateToken).mockReturnValue(promise);
    const { signal, abort, expectFailure } = controlledAbort(reason);
    const request = api.list(signal);
    abort();
    await expectFailure(request);
    expect(fetch).not.toHaveBeenCalled();
    failRefresh(new Error('Late refresh failure'));
    await Promise.allSettled([promise]);
    expect(keycloak.clearToken).not.toHaveBeenCalled();
  },
);

it.each(['Bad gateway', JSON.stringify({ detail: '   ' })])(
  'uses a generic message when the API gives no usable detail (%s)',
  async (body) => {
    fetch.mockResolvedValue(new Response(body, { status: 502 }));
    await expect(api.list()).rejects.toThrow("We couldn't complete your request.");
  },
);

it.each(['cancel', 'timeout'] as const)(
  'preserves caller cancellation and the deadline during fetch (%s)',
  async (reason) => {
    const started = deferred<void>();
    fetch.mockImplementation((_url, init: RequestInit) => {
      const signal = init.signal as AbortSignal;
      started.resolve();
      return new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    });
    const { signal, abort, expectFailure } = controlledAbort(reason);
    const request = reason === 'cancel' ? api.list(signal) : api.preferences(signal);
    await started.promise;
    abort();
    await expectFailure(request);
    expect(AbortSignal.timeout).toHaveBeenCalledWith(15000);
    expect(fetch).toHaveBeenCalledOnce();
  },
);

it.each([
  new TypeError('Failed to fetch'),
  new SyntaxError('Unexpected end of JSON input'),
  Object.assign(new Error(), { response: new Response(null, { status: 503 }) }),
  Object.assign(new Error(), { response: new Response(null, { status: 429 }) }),
])('keeps the session after a temporary token refresh failure (%#)', async (error) => {
  vi.mocked(keycloak.updateToken).mockRejectedValueOnce(error);
  await expect(api.list()).rejects.toThrow('Check your connection');
  expect(keycloak.clearToken).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();

  fetch.mockResolvedValueOnce(Response.json(emptyPage));
  await expect(api.list()).resolves.toEqual(emptyPage);
  expect(fetch).toHaveBeenCalledOnce();
});

it.each([
  { action: 'pause', resumeOn: null },
  { action: 'pause', resumeOn: '2026-11-10' },
  { action: 'skip' },
  { action: 'resume' },
] as const)('targets the correct occurrence on $action ($resumeOn)', async (request) => {
  const { action } = request;
  fetch.mockResolvedValue(
    action === 'skip' ? new Response(null, { status: 204 }) : Response.json(occurrence),
  );
  // An override can change the displayed deadline without moving the series.
  const moved = { ...occurrence, due_date: '2026-11-04' };
  if (action === 'pause') await api.pause(moved, request.resumeOn, 'action');
  else await api[action](moved, 'action');
  expect(fetch).toHaveBeenCalledOnce();
  const [path, init] = fetch.mock.calls[0];
  const url = new URL(path, 'https://app.example.test');
  expect(url.pathname.endsWith(`/api/tasks/task/${action}`)).toBe(true);
  expect(init.method).toBe('POST');
  expect(Object.fromEntries(url.searchParams)).toEqual({
    expected_updated_at: occurrence.updated_at,
    undo_id: 'action',
    ...(action === 'skip' && { scheduled_date: occurrence.scheduled_date }),
  });
  if (action === 'pause') {
    expect(JSON.parse(init.body)).toEqual({
      scheduled_date: occurrence.scheduled_date,
      resume_on: request.resumeOn,
    });
  } else {
    expect(init.body).toBeUndefined();
  }
});

it('does not clear a newer token or replay a write after a late 401', async () => {
  const reply = deferred<Response>();
  const sent = deferred<void>();
  fetch.mockImplementationOnce(() => {
    sent.resolve();
    return reply.promise;
  });
  const write = api.remove(task);
  await sent.promise;
  keycloak.token = 'new-token';
  reply.resolve(new Response(null, { status: 401 }));
  await expect(write).rejects.toThrow("We couldn't complete your request.");
  expect(keycloak.clearToken).not.toHaveBeenCalled();
  expect(fetch).toHaveBeenCalledOnce();
});

it.each([
  { reason: 'no content', response: () => new Response(null, { status: 204 }) },
  { reason: 'JSON null', response: () => Response.json(null) },
  { reason: 'missing counts', response: () => Response.json({ items: [], total: 0 }) },
  {
    reason: 'an invalid deadline',
    response: () => Response.json({ ...emptyPage, refresh_after: 'later' }),
  },
  { reason: 'a missing task', response: () => Response.json({ ...emptyPage, items: [null] }) },
  { reason: 'an array', response: () => Response.json([]) },
  { reason: 'a pending operation', response: () => Response.json(emptyPage, { status: 202 }) },
])('rejects $reason in place of a task page', async ({ response }) => {
  fetch.mockResolvedValueOnce(response());
  await expect(api.list()).rejects.toThrow("We couldn't complete your request.");
  expect(fetch).toHaveBeenCalledOnce();
  expect(keycloak.clearToken).not.toHaveBeenCalled();
});

const signal = new AbortController().signal;

it.each([
  ['workspaces', () => api.workspaces(), null],
  ['tags', () => api.tags(signal), { id: 'tag', name: 42 }],
] as const)(
  'rejects invalid %s before rendering and accepts a later refresh',
  async (_, load, bad) => {
    const item = {
      id: 'home',
      name: 'Home',
      color: 'sage',
      icon: 'home',
      open_count: 1,
      task_count: 1,
    };
    fetch
      .mockResolvedValueOnce(Response.json([item, bad]))
      .mockResolvedValueOnce(Response.json([item]));
    await expect(load()).rejects.toThrow("We couldn't complete your request.");
    expect(fetch).toHaveBeenCalledOnce();
    expect(keycloak.clearToken).not.toHaveBeenCalled();
    await expect(load()).resolves.toEqual([item]);
  },
);

const day = '2027-01-01';
it.each([
  ['sidebar counts', () => api.taskCounts(signal, 'work', day)],
  ['schedule', () => api.schedule(occurrence.recurrence, day, day, 1, signal)],
  ['tag list', () => api.tags(signal)],
  ['tagged tasks', () => api.taggedTasks('tag', 1, '', signal)],
  ['completion history', () => api.completions('', day, 1, signal)],
  ['series history', () => api.seriesHistory('', 'series', day, day, 1, signal)],
  ['token usage history', () => api.usageHistory(signal)],
  ['token usage', () => api.tokenUsage(signal)],
  ['edited token', () => api.editToken('token', { name: 'Calendar' })],
  ['new tag', () => api.createTag({ name: 'Home', color: 'sage' })],
  ['workspace update', () => api.updateWorkspace('work', { name: 'Studio' })],
  ['profile update', () => api.updateAccount({ first_name: 'Alex' })],
  ['email change', () => api.updateEmail('alex@example.com', 'password')],
  ['regenerated token', () => api.regenerateToken('token', null)],
  ['linked task', () => api.task('task')],
  ['reminder snooze', () => api.snooze('task', 'receipt')],
  ['task update', () => api.update(task, { completed: true })],
  ['preferences response', () => api.preferences()],
  ['analytics report', () => api.analytics('status=all')],
  ['task export', () => api.exportAccount()],
] as const)('rejects a generic 200 object for %s without replaying it', async (_, call) => {
  fetch.mockResolvedValueOnce(Response.json({ pending: true }));
  await expect(call()).rejects.toThrow("We couldn't complete your request.");
  expect(fetch).toHaveBeenCalledOnce();
  expect(keycloak.clearToken).not.toHaveBeenCalled();
});

it('rejects a token rotation missing its one-time secret without rotating again', async () => {
  const token: PersonalToken = {
    id: 'token',
    name: 'Calendar',
    permission: 'read',
    suffix: '1234',
    created_at: '2027-01-01T12:00:00Z',
    expires_at: null,
    last_used_at: null,
    last_used_ip: null,
    workspace_ids: null,
    ip_allowlist: null,
  };
  fetch.mockResolvedValueOnce(Response.json({ token }));
  await expect(api.regenerateToken(token.id, null)).rejects.toThrow(
    "We couldn't complete your request.",
  );
  expect(fetch).toHaveBeenCalledOnce();
});

it('keeps invalid defaults out of the task heading and accepts a later valid response', async () => {
  fetch
    .mockResolvedValueOnce(Response.json({ ...defaultPreferences, default_view: 'unknown' }))
    .mockResolvedValueOnce(Response.json(defaultPreferences));
  await expect(api.preferences()).rejects.toThrow("We couldn't complete your request.");
  await expect(api.preferences()).resolves.toEqual(defaultPreferences);
});

it('rejects incomplete or invalid account limits and accepts empty and full quotas on retry', async () => {
  const limits = {
    workspaces: { used: 1, limit: 10 },
    tasks: { used: 0, limit: 10000 },
    tags: { used: 2, limit: 100 },
    tokens: { used: 10, limit: 10 },
  };
  for (const invalid of [
    { workspaces: null },
    { tasks: { used: -1, limit: 10000 } },
    { tags: { used: 2.5, limit: 100 } },
    { tokens: { used: 0, limit: 0 } },
  ]) {
    fetch.mockResolvedValueOnce(Response.json({ ...limits, ...invalid }));
    await expect(api.accountLimits()).rejects.toThrow("We couldn't complete your request.");
  }
  fetch.mockResolvedValueOnce(Response.json(limits));
  await expect(api.accountLimits()).resolves.toEqual(limits);
  expect(keycloak.clearToken).not.toHaveBeenCalled();
});

it('distinguishes a token challenge from session loss and other access denials', async () => {
  fetch.mockResolvedValueOnce(
    Response.json({ detail: { code: 'reauthentication_required' } }, { status: 403 }),
  );
  await expect(api.regenerateToken('token', null)).rejects.toBeInstanceOf(ReauthenticationRequired);
  fetch.mockResolvedValueOnce(Response.json({ detail: 'Forbidden' }, { status: 403 }));
  await expect(api.regenerateToken('token', null)).rejects.toThrow('Forbidden');
  expect(keycloak.clearToken).not.toHaveBeenCalled();
});

const reference = '8860d6d1-fb33-422a-b777-4fb5f2170bd3';

it.each([
  [204, null, { status: 'completed' }],
  [202, { reference }, { status: 'pending', reference }],
  [503, { reference }, { status: 'unknown', reference }],
  [200, { pending: true }, { status: 'unknown' }],
  [202, { pending: true }, { status: 'unknown' }],
  [202, { reference: 'private upstream data' }, { status: 'unknown' }],
] as const)(
  'interprets deletion response %i %j without retrying',
  async (status, body, outcome) => {
    fetch.mockResolvedValueOnce(
      body === null ? new Response(null, { status }) : Response.json(body, { status }),
    );
    await expect(api.deleteAccount('password', 'DELETE')).resolves.toEqual(outcome);
    expect(fetch).toHaveBeenCalledOnce();
    expect(keycloak.clearToken).not.toHaveBeenCalled();
  },
);

it('sends deletion credentials once without following redirects and treats a lost response as uncertain', async () => {
  fetch.mockRejectedValueOnce(new TypeError('Failed to fetch'));
  await expect(api.deleteAccount('password', 'DELETE')).resolves.toEqual({ status: 'unknown' });
  expect(fetch).toHaveBeenCalledExactlyOnceWith(
    expect.stringMatching(/\/api\/account$/),
    expect.objectContaining({ method: 'DELETE', redirect: 'error' }),
  );
  expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({
    current_password: 'password',
    confirmation: 'DELETE',
  });
  expect(keycloak.clearToken).not.toHaveBeenCalled();
});

it('keeps a rejected deletion retryable when the current password was wrong', async () => {
  const detail = 'Your current password is incorrect.';
  fetch.mockResolvedValueOnce(Response.json({ detail }, { status: 400 }));
  await expect(api.deleteAccount('wrong', 'DELETE')).rejects.toThrow(detail);
  expect(keycloak.clearToken).not.toHaveBeenCalled();
  expect(fetch).toHaveBeenCalledOnce();
});

it('guards completion from a reminder and surfaces a stale occurrence without replaying it', async () => {
  const detail = 'This reminder is no longer active.';
  fetch.mockResolvedValueOnce(Response.json({ detail }, { status: 409 }));
  const result = api.completeReminder(occurrence, 'delivery', 'undo');
  await expect(result).rejects.toBeInstanceOf(ConflictError);
  await expect(result).rejects.toThrow(detail);
  expect(fetch).toHaveBeenCalledOnce();
  const [path, init] = fetch.mock.calls[0];
  const url = new URL(path, 'https://app.example.test');
  expect(url.pathname).toMatch(/\/api\/reminders\/task\/delivery\/complete$/);
  expect(init.method).toBe('POST');
  expect(Object.fromEntries(url.searchParams)).toEqual({
    expected_updated_at: occurrence.updated_at,
    undo_id: 'undo',
  });
});

it('requests the smaller page size used by the tag dialog', async () => {
  const page = { items: [], total: 0, page: 2, page_size: 10 };
  fetch.mockResolvedValue(Response.json(page));
  await expect(api.taggedTasks('books', 2, 'A & B', new AbortController().signal)).resolves.toEqual(
    page,
  );
  const url = new URL(fetch.mock.calls[0][0], 'https://app.example.test');
  expect(Object.fromEntries(url.searchParams)).toEqual({
    page: '2',
    page_size: '10',
    query: 'A & B',
  });
});

it.each([
  { page: undefined },
  { page: 0 },
  { page: 1_000_001 },
  { page_size: undefined },
  { page_size: 101 },
  { page_size: 0 },
  { total: -1 },
  { page_size: 1, total: 2, items: [task, task] },
])('rejects invalid response pagination %o', async (invalid) => {
  fetch.mockResolvedValue(Response.json({ ...emptyPage, ...invalid }));
  await expect(api.list()).rejects.toThrow("We couldn't complete your request.");
});
