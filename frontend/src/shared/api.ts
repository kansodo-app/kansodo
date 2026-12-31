import type {
  AccountExport,
  AccountLimits,
  AccountProfile,
  AccountSession,
  CompletionPage,
  Page,
  Preferences,
  Recurrence,
  Report,
  Schedule,
  TagCreate,
  TagRead,
  TagUpdate,
  TaggedTasks,
  Task,
  TaskCreate,
  TaskDetail,
  TaskHistory,
  TaskListQuery,
  TaskPage,
  TaskRead,
  TaskSummary,
  TaskUpdate,
  WorkspaceCreate,
  WorkspaceRead,
  WorkspaceUpdate,
} from './contracts';
import {
  MAX_PAGE,
  MAX_PAGE_SIZE,
  TAGGED_PAGE_SIZE,
  defaultPreferences,
  sortLabels,
  taskViews,
} from './contracts';
import { keycloak } from './auth';
import { sameSelection } from './sameSelection';
import {
  connectionError,
  ConflictError,
  NotFoundError,
  ReauthenticationRequired,
  requestError,
  SessionExpiredError,
  temporaryRefreshFailure,
} from './errors';

const baseUrl = import.meta.env.KANSODO_API_URL.replace(/\/$/, '');

const requestTimeoutMs = 15_000;

async function refreshAccessToken(signal: AbortSignal): Promise<void> {
  // Keycloak shares refresh requests and offers no cancellation signal. Stop
  // waiting locally without cancelling a refresh another request may still need.
  let onAbort!: () => void;
  const aborted = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    await Promise.race([keycloak.updateToken(30), aborted]);
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}

function sessionExpired(): never {
  keycloak.clearToken();
  throw new SessionExpiredError();
}

function errorDetail(body: unknown): string {
  if (!body || typeof body !== 'object' || !('detail' in body)) return requestError;
  const { detail } = body;
  return typeof detail === 'string' && detail.trim() ? detail : requestError;
}

type DeletionOutcome =
  | { status: 'completed' }
  | { status: 'pending'; reference: string }
  | { status: 'unknown'; reference?: string };

async function request<T>(
  path: string,
  init: RequestInit = {},
  expected: 'object' | 'array' | 'empty' | 'deletion' = 'object',
): Promise<T> {
  const timeout = AbortSignal.timeout(requestTimeoutMs);
  const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
  signal.throwIfAborted();
  try {
    await refreshAccessToken(signal);
    signal.throwIfAborted();
  } catch (error) {
    if (init.signal?.aborted) throw error;
    if (signal.aborted || temporaryRefreshFailure(error)) {
      throw new Error(connectionError);
    }
    sessionExpired();
  }
  const token = keycloak.token;
  if (!token) throw new Error('Please sign in to continue.');

  let response: Response;
  let body: unknown;
  try {
    response = await fetch(`${baseUrl}/api${path}`, {
      ...init,
      headers: {
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
        Authorization: `Bearer ${token}`,
      },
      signal,
    });
    signal.throwIfAborted();
    if (response.status !== 204 && response.status !== 401) {
      body = await response.json().catch((error: unknown) => {
        if (signal.aborted || response.ok) throw error;
        // Proxies can return non-JSON errors; retain the generic API message.
        return null;
      });
    }
  } catch (error) {
    if (init.signal?.aborted) throw error;
    if (expected === 'deletion') return { status: 'unknown' } as T;
    throw new Error(connectionError);
  }
  if (expected === 'deletion') {
    if (response.status === 204) return { status: 'completed' } as T;
    const reference = (body as { reference?: unknown } | null)?.reference;
    const valid =
      typeof reference === 'string' &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(reference);
    if (response.status === 202 && valid) return { status: 'pending', reference } as T;
    if (response.status >= 500 || response.ok)
      return { status: 'unknown', reference: valid ? reference : undefined } as T;
  }
  if (response.status === 401) {
    // A parallel refresh may have replaced the rejected token in flight.
    // Keep the new session and let the caller decide whether to retry.
    if (keycloak.token && keycloak.token !== token) throw new Error(requestError);
    sessionExpired();
  }
  if (
    response.status === 403 &&
    (body as { detail?: { code?: string } } | null)?.detail?.code === 'reauthentication_required'
  )
    throw new ReauthenticationRequired();
  if (response.status === 413)
    throw new Error("There's too much information to save. Shorten your text and try again.");
  if (response.status === 404) throw new NotFoundError(errorDetail(body));
  if (response.status === 409) throw new ConflictError(errorDetail(body));
  if (!response.ok) throw new Error(errorDetail(body));
  // A pending operation or a proxy response must not confirm a mutation.
  if (expected === 'empty') {
    if (response.status !== 204) throw new Error(requestError);
  } else if (
    (response.status !== 200 && response.status !== 201) ||
    !body ||
    typeof body !== 'object' ||
    Array.isArray(body) !== (expected === 'array')
  ) {
    throw new Error(requestError);
  }
  return body as T;
}

function requestEmpty(path: string, init: RequestInit) {
  return request<void>(path, init, 'empty');
}

// A proxy can return a 200 JSON object even when no task was returned.
function hasTaskData(task: TaskRead) {
  return (
    typeof task?.id === 'string' &&
    typeof task.workspace_id === 'string' &&
    typeof task.updated_at === 'string' &&
    typeof task.title === 'string' &&
    typeof task.description === 'string' &&
    typeof task.completed === 'boolean' &&
    (!task.recurrence || Array.isArray(task.recurrence.weekdays))
  );
}

async function requestTask<T extends TaskRead = TaskRead>(path: string, init: RequestInit) {
  const task = await request<T>(path, init);
  if (!hasTaskData(task)) throw new Error(requestError);
  return task;
}

async function requestPage<T extends Page<unknown>>(path: string, signal?: AbortSignal) {
  const page = await request<T>(path, { signal });
  if (
    !Array.isArray(page.items) ||
    !Number.isSafeInteger(page.total) ||
    page.total < 0 ||
    !Number.isInteger(page.page) ||
    page.page < 1 ||
    page.page > MAX_PAGE ||
    !Number.isInteger(page.page_size) ||
    page.page_size < 1 ||
    page.page_size > MAX_PAGE_SIZE ||
    page.items.length > page.page_size
  )
    throw new Error(requestError);
  return page;
}

type NamedItem = { id: string; name: string };

function hasName(item: NamedItem) {
  return (
    typeof item?.id === 'string' && !!item.id && typeof item.name === 'string' && !!item.name.trim()
  );
}

async function requestCatalog<T extends NamedItem>(path: string, signal?: AbortSignal) {
  const items = await request<T[]>(path, { signal }, 'array');
  if (!items.every(hasName)) throw new Error(requestError);
  return items;
}

async function requestNamed<T extends NamedItem>(path: string, init: RequestInit) {
  const item = await request<T>(path, init);
  if (!hasName(item)) throw new Error(requestError);
  return item;
}

async function requestProfile(path: string, init: RequestInit) {
  const profile = await request<AccountProfile>(path, init);
  if (
    typeof profile.email !== 'string' ||
    typeof profile.first_name !== 'string' ||
    typeof profile.last_name !== 'string'
  )
    throw new Error(requestError);
  return profile;
}

function validSummary(data: TaskSummary) {
  const keys = [
    'all',
    'open',
    'active',
    'paused',
    'completed',
    'due_today',
    'upcoming',
    'overdue',
  ] as const;
  return (
    keys.every((key) => Number.isInteger(data.counts?.[key])) &&
    (data.refresh_after == null || (Number.isFinite(data.refresh_after) && data.refresh_after > 0))
  );
}

async function requestPreferences(init: RequestInit) {
  const data = await request<Preferences>('/account/preferences', init);
  if (
    !taskViews.includes(data.default_view) ||
    !Object.hasOwn(sortLabels, data.default_sort) ||
    typeof data.timezone !== 'string' ||
    !Array.isArray(data.working_days) ||
    !Array.isArray(data.sidebar_order) ||
    !sameSelection(defaultPreferences.sidebar_order, data.sidebar_order) ||
    !Array.isArray(data.hidden_sidebar_views) ||
    !Array.isArray(data.hidden_task_counts)
  )
    throw new Error(requestError);
  return data;
}

function taskPath(task: Task, checkVersion: boolean, undoId?: string) {
  const params = new URLSearchParams({ workspace_id: task.workspace_id });
  if (checkVersion) params.set('expected_updated_at', task.updated_at);
  if (undoId) params.set('undo_id', undoId);
  return `/tasks/${encodeURIComponent(task.id)}?${params}`;
}

function seriesPath(task: Task, action: 'pause' | 'resume' | 'skip', undoId: string) {
  const params = new URLSearchParams({ undo_id: undoId, expected_updated_at: task.updated_at });
  if (action === 'skip') params.set('scheduled_date', task.scheduled_date!);
  return `/tasks/${encodeURIComponent(task.id)}/${action}?${params}`;
}

function historyPath(query: string, fields: Record<string, string | number>) {
  const params = new URLSearchParams(query);
  for (const [key, value] of Object.entries(fields)) params.set(key, String(value));
  return `/task-history?${params}`;
}

function json(method: 'POST' | 'PATCH' | 'DELETE', payload: unknown): RequestInit {
  return { method, body: JSON.stringify(payload) };
}

// A form can stay open while another tab updates the same record.
export function changedFields<T extends object>(original: T, draft: Partial<T>): Partial<T> {
  const changes: Partial<T> = {};
  for (const key in draft) {
    if (draft[key] !== original[key]) changes[key] = draft[key];
  }
  return changes;
}

export interface PersonalToken {
  id: string;
  name: string;
  permission: 'read' | 'write' | 'full';
  suffix: string;
  created_at: string;
  expires_at: string | null;
  last_used_at: string | null;
  last_used_ip: string | null;
  workspace_ids: string[] | null;
  ip_allowlist: string[] | null;
}

export type TokenUsage = { limit: number; remaining: number; reset_at: number | null };
interface UsageDetails {
  failures: number;
  endpoints: Record<string, number>;
  durations: Record<string, number>;
}
export interface UsageHistory {
  hour: string;
  today: string;
  series: {
    token_id: string;
    name: string;
    revoked: boolean;
    hours: number[];
    days: number[];
    hourly: Record<number, UsageDetails>;
    daily: Record<number, UsageDetails>;
  }[];
}
export interface TokenEvent {
  duration_ms: number | null;
  id: number;
  token_id: string;
  name: string;
  revoked: boolean;
  method: string;
  endpoint: string;
  status: number;
  ip: string | null;
  occurred_at: string;
}

interface IssuedToken {
  token: PersonalToken;
  secret: string;
}

async function issueToken(path: string, data: unknown) {
  const issued = await request<IssuedToken>(path, json('POST', data));
  if (!issued.token?.id || typeof issued.secret !== 'string' || !issued.secret)
    throw new Error(requestError);
  return issued;
}

export const developerBasePath = '/api/v1';
export const developerUrl = baseUrl + developerBasePath;
export const api = {
  tokens: (signal: AbortSignal) => request<PersonalToken[]>('/account/tokens', { signal }, 'array'),
  tokenUsage: async (signal: AbortSignal) => {
    const usage = await request<TokenUsage>('/account/tokens/usage', { signal });
    if (!Number.isInteger(usage.limit) || !Number.isInteger(usage.remaining))
      throw new Error(requestError);
    return usage;
  },
  usageHistory: async (signal: AbortSignal) => {
    const history = await request<UsageHistory>('/account/tokens/usage/history', { signal });
    if (!Array.isArray(history.series)) throw new Error(requestError);
    return history;
  },
  tokenActivity: (signal: AbortSignal) =>
    request<TokenEvent[]>('/account/tokens/activity', { signal }, 'array'),
  editToken: (
    id: string,
    data: {
      name: string;
      permission?: PersonalToken['permission'];
      workspace_ids?: string[] | null;
      ip_allowlist?: string[] | null;
    },
  ) => requestNamed<PersonalToken>('/account/tokens/' + id, json('PATCH', data)),
  createToken: (
    data: Pick<
      PersonalToken,
      'name' | 'permission' | 'expires_at' | 'workspace_ids' | 'ip_allowlist'
    >,
  ) => issueToken('/account/tokens', data),
  regenerateToken: (id: string, expires_at: string | null) =>
    issueToken('/account/tokens/' + id + '/regenerate', { expires_at }),
  revokeToken: (id: string) => requestEmpty('/account/tokens/' + id, { method: 'DELETE' }),
  tags: (signal: AbortSignal) => requestCatalog<TagRead>('/tags', signal),
  createTag: (data: TagCreate) => requestNamed<TagRead>('/tags', json('POST', data)),
  updateTag: (id: string, data: TagUpdate) =>
    requestNamed<TagRead>('/tags/' + id, json('PATCH', data)),
  deleteTag: (id: string) => requestEmpty('/tags/' + id, { method: 'DELETE' }),
  taggedTasks: (id: string, page: number, query: string, signal: AbortSignal) =>
    requestPage<TaggedTasks>(
      `/tags/${id}/tasks?page=${page}&page_size=${TAGGED_PAGE_SIZE}&query=${encodeURIComponent(query)}`,
      signal,
    ),
  analytics: async (query: string, signal?: AbortSignal) => {
    const report = await request<Report>(`/analytics?compact=true&${query}`, { signal });
    if (
      !Array.isArray(report.days) ||
      !Array.isArray(report.tasks) ||
      (report.recurring &&
        (!Array.isArray(report.recurring.series) || !Array.isArray(report.recurring.forecast)))
    )
      throw new Error(requestError);
    return report;
  },
  seriesHistory: (
    query: string,
    seriesId: string,
    start: string,
    end: string,
    page: number,
    signal: AbortSignal,
  ) =>
    requestPage<TaskHistory>(historyPath(query, { series_id: seriesId, start, end, page }), signal),
  completions: (query: string, day: string, page: number, signal: AbortSignal) =>
    requestPage<CompletionPage>(
      historyPath(query, { compact: 'true', kind: 'completed', start: day, end: day, page }),
      signal,
    ),
  snooze: (id: string, receipt: string, minutes: 10 | 30 | 60 = 10) =>
    requestEmpty(
      `/reminders/${encodeURIComponent(id)}/${encodeURIComponent(receipt)}/snooze?minutes=${minutes}`,
      { method: 'POST' },
    ),
  completeReminder: (task: Task, delivery: string, undoId: string) => {
    const params = new URLSearchParams({ expected_updated_at: task.updated_at, undo_id: undoId });
    return requestEmpty(
      `/reminders/${encodeURIComponent(task.id)}/${encodeURIComponent(delivery)}/complete?${params}`,
      { method: 'POST' },
    );
  },
  task: (id: string, signal?: AbortSignal, receipt?: string | null) => {
    const query = receipt ? '?snooze_receipt=' + encodeURIComponent(receipt) : '';
    return requestTask<TaskDetail>(`/tasks/${encodeURIComponent(id)}${query}`, { signal });
  },
  workspaces: (signal?: AbortSignal) => requestCatalog<WorkspaceRead>('/workspaces', signal),
  createWorkspace: (workspace: WorkspaceCreate) =>
    requestNamed<WorkspaceRead>('/workspaces', json('POST', workspace)),
  updateWorkspace: (id: string, workspace: WorkspaceUpdate) =>
    requestNamed<WorkspaceRead>(`/workspaces/${encodeURIComponent(id)}`, json('PATCH', workspace)),
  removeWorkspace: (id: string, destinationId: string) =>
    requestEmpty(
      `/workspaces/${encodeURIComponent(id)}?destination_workspace_id=${encodeURIComponent(destinationId)}`,
      { method: 'DELETE' },
    ),
  preferences: (signal?: AbortSignal, initialize = false) =>
    requestPreferences({
      signal,
      ...(initialize &&
        json('POST', { timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC' })),
    }),
  savePreferences: (preferences: Partial<Preferences>) =>
    requestPreferences(json('PATCH', preferences)),
  async accountLimits(signal?: AbortSignal) {
    const data = await request<AccountLimits>('/account/limits', { signal });
    for (const item of [data.workspaces, data.tasks, data.tags, data.tokens]) {
      if (
        !Number.isSafeInteger(item?.used) ||
        item.used < 0 ||
        !Number.isSafeInteger(item.limit) ||
        item.limit <= 0
      )
        throw new Error(requestError);
    }
    return data;
  },
  sessions: (signal?: AbortSignal) =>
    request<AccountSession[]>('/account/sessions', { signal }, 'array'),
  signOutSessions: (id?: string) =>
    requestEmpty(`/account/sessions${id ? '/' + encodeURIComponent(id) : ''}`, {
      method: 'DELETE',
    }),
  exportAccount: async () => {
    const data = await request<AccountExport>('/account/export');
    if (
      data.version !== 2 ||
      typeof data.exported_at !== 'string' ||
      !Array.isArray(data.workspaces) ||
      !Array.isArray(data.tags) ||
      !Array.isArray(data.tasks) ||
      !data.tasks.every(hasTaskData)
    )
      throw new Error(requestError);
    return data;
  },
  deleteAccount: (current_password: string, confirmation: string) =>
    request<DeletionOutcome>(
      '/account',
      { ...json('DELETE', { current_password, confirmation }), redirect: 'error' },
      'deletion',
    ),
  account: (signal?: AbortSignal) => requestProfile('/account', { signal }),
  updateAccount: (profile: Partial<Pick<AccountProfile, 'first_name' | 'last_name'>>) =>
    requestProfile('/account', json('PATCH', profile)),
  changePassword: (current_password: string, new_password: string) =>
    requestEmpty('/account/password', json('POST', { current_password, new_password })),
  updateEmail: (email: string, current_password: string) =>
    requestProfile('/account/email', json('POST', { email, current_password })),
  taskCounts: async (signal: AbortSignal, workspace_id: string, today: string) => {
    const params = new URLSearchParams({ workspace_id, today });
    const summary = await request<TaskSummary>(`/tasks/counts?${params}`, { signal });
    if (!validSummary(summary)) throw new Error(requestError);
    return summary;
  },
  list: async (signal?: AbortSignal, options: TaskListQuery = {}) => {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(options)) {
      if (Array.isArray(value)) value.forEach((entry) => params.append(key, entry));
      else if (value !== undefined) params.set(key, String(value));
    }
    const page = await requestPage<TaskPage>(`/tasks${params.size ? '?' + params : ''}`, signal);
    if (!page.items.every(hasTaskData) || !validSummary(page)) throw new Error(requestError);
    return page;
  },
  schedule: async (
    recurrence: Recurrence,
    scheduled_date: string,
    due_date: string,
    anchor_day: number,
    signal: AbortSignal,
  ) => {
    const schedule = await request<Schedule>('/tasks/schedule', {
      ...json('POST', { recurrence, scheduled_date, due_date, anchor_day }),
      signal,
    });
    if (!Array.isArray(schedule.dates)) throw new Error(requestError);
    return schedule;
  },
  pause: (task: Task, resume_on: string | null, undoId: string) =>
    requestTask(
      seriesPath(task, 'pause', undoId),
      json('POST', { scheduled_date: task.scheduled_date, resume_on }),
    ),
  resume: (task: Task, undoId: string) =>
    requestTask(seriesPath(task, 'resume', undoId), { method: 'POST' }),
  skip: (task: Task, undoId: string) =>
    requestEmpty(seriesPath(task, 'skip', undoId), { method: 'POST' }),
  create: (task: TaskCreate, undoId?: string) =>
    requestTask(undoId ? `/tasks?undo_id=${undoId}` : '/tasks', json('POST', task)),
  update: (task: Task, changes: TaskUpdate, undoId?: string) => {
    // Clearing or moving a deadline can also remove or reschedule a reminder
    // that another tab added after this editor opened.
    const checkVersion =
      !!task.recurrence ||
      'recurrence' in changes ||
      'completed' in changes ||
      'reminder' in changes ||
      'due_date' in changes ||
      'due_time' in changes;
    return requestTask(taskPath(task, checkVersion, undoId), json('PATCH', changes));
  },
  undo: (undoId: string) => requestEmpty(`/tasks/undo/${undoId}`, { method: 'POST' }),
  remove: (task: Task) => requestEmpty(taskPath(task, true), { method: 'DELETE' }),
};
