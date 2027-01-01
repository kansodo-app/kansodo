import { test, expect } from '@playwright/test';
import type {
  SavedRecurrence,
  TaskCreate,
  TaskRead,
  TaskUpdate,
  TaskListItem,
  TaskPage,
  TagCreate,
  TagRead,
  TagUpdate,
  WorkspaceCreate,
  WorkspaceRead,
  WorkspaceUpdate,
} from '../../src/shared/contracts';
import {
  DEFAULT_PAGE_SIZE,
  MAX_PAGE_SIZE,
  MAX_PAGE,
  taskTypeLabels,
} from '../../src/shared/contracts';

// TypeScript checks these expectations against the client. Playwright checks the same
// expectations against the server without generating or checking in an OpenAPI snapshot.
type Fields<T> = {
  [
    K in keyof T
  ]-?: `${undefined extends T[K] ? 'optional' : 'required'}${null extends T[K] ? ' nullable' : ''}`;
};

test('client fields and pagination agree with OpenAPI', async ({ request }) => {
  const response = await request.get('/api/v1/openapi.json');
  expect(response.ok()).toBeTruthy();
  const { components, paths } = await response.json();
  function fields(name: string) {
    const { properties, required = [] } = components.schemas[name];
    return Object.fromEntries(
      Object.keys(properties).map((key) => {
        const nullable = properties[key].anyOf?.some(
          (option: { type?: string }) => option.type === 'null',
        );
        return [
          key,
          (required.includes(key) ? 'required' : 'optional') + (nullable ? ' nullable' : ''),
        ];
      }),
    );
  }
  const create: Fields<TaskCreate> = {
    title: 'required',
    workspace_id: 'optional nullable',
    description: 'optional',
    priority: 'optional',
    tag_ids: 'optional',
    due_date: 'optional nullable',
    due_time: 'optional nullable',
    reminder: 'optional nullable',
    recurrence: 'optional nullable',
  };
  const update: Fields<TaskUpdate> = {
    ...create,
    title: 'optional',
    workspace_id: 'optional',
    completed: 'optional',
    scope: 'optional',
  };
  const read: Fields<TaskRead> = {
    id: 'required',
    title: 'required',
    description: 'required',
    priority: 'required',
    workspace_id: 'required',
    tag_ids: 'required',
    due_date: 'required nullable',
    due_time: 'required nullable',
    reminder: 'optional',
    completed: 'required',
    completed_at: 'required nullable',
    paused: 'required',
    resume_on: 'required nullable',
    recurrence: 'required nullable',
    series_id: 'required nullable',
    series_time: 'optional',
    scheduled_date: 'required nullable',
    anchor_day: 'required nullable',
    created_at: 'required',
    updated_at: 'required',
  };
  expect(fields('SavedRecurrence')).toEqual({
    frequency: 'required',
    interval: 'required',
    mode: 'required',
    weekdays: 'required',
    overdue: 'required',
    use_working_days: 'required',
    months: 'required',
    days_before_end: 'required nullable',
    last_day: 'required',
    monthly_weekday: 'required nullable',
    month_days: 'required',
    until: 'required nullable',
    remaining: 'required nullable',
  } satisfies Fields<SavedRecurrence>);
  expect(fields('TaskCreate')).toEqual(create);
  expect(fields('TaskUpdate')).toEqual(update);
  expect(fields('TaskRead')).toEqual(read);
  expect(fields('TaskListItem')).toEqual({
    ...read,
    snoozed_until: 'optional',
    reminder_at: 'optional',
    final_occurrence: 'optional',
    overdue: 'optional',
  } satisfies Fields<TaskListItem>);
  expect(fields('TaskPage')).toEqual({
    items: 'required',
    total: 'required',
    page: 'required',
    page_size: 'required',
    counts: 'required',
    refresh_after: 'optional',
  } satisfies Fields<TaskPage>);
  const tag: Fields<TagCreate> = { name: 'required', color: 'required' };
  expect(fields('TagCreate')).toEqual(tag);
  expect(fields('TagUpdate')).toEqual({
    name: 'optional',
    color: 'optional',
  } satisfies Fields<TagUpdate>);
  expect(fields('TagRead')).toEqual({
    ...tag,
    id: 'required',
    task_count: 'required',
  } satisfies Fields<TagRead>);
  const workspace: Fields<WorkspaceCreate> = {
    name: 'required',
    color: 'optional',
    icon: 'optional',
  };
  expect(fields('WorkspaceCreate')).toEqual(workspace);
  expect(fields('WorkspaceUpdate')).toEqual({
    ...workspace,
    name: 'optional',
  } satisfies Fields<WorkspaceUpdate>);
  expect(fields('WorkspaceRead')).toEqual({
    id: 'required',
    name: 'required',
    color: 'required',
    icon: 'required',
    is_primary: 'required',
    open_count: 'required',
  } satisfies Fields<WorkspaceRead>);
  for (const path of ['/tasks', '/analytics', '/task-history']) {
    const taskType = paths[path].get.parameters.find(
      (param: { name: string }) => param.name === 'task_type',
    );
    expect(taskType.schema).toMatchObject({
      default: 'all',
      enum: ['all', ...Object.keys(taskTypeLabels)],
    });
  }
  for (const path of ['/tasks', '/tags/{tag_id}/tasks', '/task-history']) {
    const params = paths[path].get.parameters;
    const schema = (key: string) =>
      params.find((param: { name: string }) => param.name === key).schema;
    expect(schema('page')).toMatchObject({ default: 1, minimum: 1, maximum: MAX_PAGE });
    expect(schema('page_size')).toMatchObject({
      default: DEFAULT_PAGE_SIZE,
      minimum: 1,
      maximum: MAX_PAGE_SIZE,
    });
  }
});

test('the gateway rejects oversized API requests with plain text', async ({ request }) => {
  const response = await request.post('/api/v1/tasks', {
    headers: { 'Content-Type': 'application/json' },
    data: '{}'.padEnd(65537),
  });
  expect(response.status()).toBe(413);
  expect(await response.text()).toBe('Request Entity Too Large');
});

test('the app origin serves API responses and enforces authentication', async ({ request }) => {
  const health = await request.get('/api/health');
  expect(health.status()).toBe(200);
  expect(await health.json()).toEqual({ status: 'ok' });
  const account = await request.get('/api/account');
  expect(account.status()).toBe(401);
  expect(account.headers()['content-type']).toContain('application/json');
});

test('frontend pages, assets, and errors carry framing restrictions', async ({ request }) => {
  const index = await request.get('/');
  const script = (await index.text()).match(/src="(\/assets\/[^"\s]+\.js)"/);
  expect(script, 'The production index must reference a built script').not.toBeNull();

  for (const [path, status] of [
    ['/', 200],
    ['/account', 200],
    ['/analytics', 200],
    [script![1], 200],
    ['/assets/sec004-missing.js', 404],
  ] as const) {
    const response = path === '/' ? index : await request.get(path);
    expect(response.status(), path).toBe(status);
    expect(response.headers()['content-security-policy'], path).toBe("frame-ancestors 'none'");
    expect(response.headers()['x-frame-options'], path).toBe('DENY');
    expect(response.headers()['x-content-type-options'], path).toBe('nosniff');
    expect(response.headers()['referrer-policy'], path).toBe('strict-origin-when-cross-origin');
  }
});

test('built JavaScript and CSS support gzip with correct caching and content types', async ({
  request,
}) => {
  const index = await request.get('/');
  const html = await index.text();
  expect(index.headers()['cache-control']).toContain('no-cache');
  for (const [extension, contentType] of [
    ['js', 'application/javascript'],
    ['css', 'text/css'],
  ]) {
    const asset = html.match(new RegExp(`(?:src|href)="(/assets/[^"\\s]+\\.${extension})"`));
    expect(asset, `Production index must reference built ${extension}`).not.toBeNull();
    const plain = await request.get(asset![1], { headers: { 'Accept-Encoding': 'identity' } });
    const compressed = await request.get(asset![1], {
      headers: { 'Accept-Encoding': 'gzip', Via: '1.1 compression-test' },
    });
    expect(plain.status()).toBe(200);
    expect(compressed.status()).toBe(200);
    expect(plain.headers()['content-encoding']).toBeUndefined();
    expect(compressed.headers()['content-encoding']).toBe('gzip');
    for (const response of [plain, compressed]) {
      expect(response.headers()['content-type']).toContain(contentType);
      expect(response.headers()['vary']).toContain('Accept-Encoding');
      expect(response.headers()['cache-control']).toContain('max-age=31536000');
      expect(response.headers()['cache-control']).toContain('immutable');
    }
    // Playwright decodes compressed bodies; both representations must match.
    expect(await compressed.body()).toEqual(await plain.body());
    const revalidated = await request.get(asset![1], {
      headers: {
        'Accept-Encoding': 'gzip',
        'If-Modified-Since': compressed.headers()['last-modified'],
      },
    });
    expect(revalidated.status()).toBe(304);
  }
});
