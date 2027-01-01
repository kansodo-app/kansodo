import { act, renderHook } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { api } from '../../src/shared/api';
import type { Task } from '../../src/shared/contracts';
import { useTaskActions } from '../../src/features/tasks/useTaskActions';
import { deferred } from './setup';
import { occurrence, task } from './tasks';

vi.mock('../../src/shared/api', () => ({ api: { update: vi.fn(), create: vi.fn() } }));

const onUpdated = vi.fn();
const onDuplicated = vi.fn();
const onError = vi.fn();
const onNotice = vi.fn();

function mount(email_reminders = true) {
  return renderHook(() =>
    useTaskActions(onUpdated, onDuplicated, onError, onNotice, {
      timezone: 'UTC',
      email_reminders,
    }),
  );
}

beforeEach(() => vi.resetAllMocks());

it('blocks repeated and conflicting actions on the same task before rendering', async () => {
  const { promise, resolve: finish } = deferred<Task>();
  vi.mocked(api.update).mockReturnValue(promise);
  const { result } = mount();
  let pending!: Promise<void>;
  act(() => {
    pending = result.current.toggle(task);
    void result.current.toggle(task);
    void result.current.duplicate(task);
  });
  expect(api.update).toHaveBeenCalledExactlyOnceWith(task, { completed: true }, expect.any(String));
  expect(api.create).not.toHaveBeenCalled();
  expect(result.current.pending).toEqual([task.id]);
  const updated = { ...task, completed: true };
  await act(async () => {
    finish(updated);
    await pending;
  });
  expect(onUpdated).toHaveBeenCalledExactlyOnceWith(updated);
  expect(onNotice).toHaveBeenCalledWith('Task completed.', expect.any(String));
  expect(result.current.pending).toEqual([]);
});

it('keeps the first task pending when a second task finishes first', async () => {
  const firstUpdate = deferred<Task>();
  const secondUpdate = deferred<Task>();
  vi.mocked(api.update)
    .mockReturnValueOnce(firstUpdate.promise)
    .mockReturnValueOnce(secondUpdate.promise);
  const second = { ...task, id: 'second', completed: true };
  const { result } = mount();
  let firstAction!: Promise<void>;
  let secondAction!: Promise<void>;
  act(() => {
    firstAction = result.current.toggle(task);
    secondAction = result.current.toggle(second);
  });
  const [[, , firstUndo], [, , secondUndo]] = vi.mocked(api.update).mock.calls;
  expect(firstUndo).toBeTruthy();
  expect(secondUndo).toBeTruthy();
  expect(secondUndo).not.toBe(firstUndo);
  expect(result.current.pending).toEqual([task.id, second.id]);
  await act(async () => {
    secondUpdate.resolve({ ...second, completed: false });
    await secondAction;
  });
  expect(result.current.pending).toEqual([task.id]);
  expect(onUpdated).toHaveBeenCalledExactlyOnceWith({ ...second, completed: false });
  expect(onNotice).toHaveBeenLastCalledWith('Task moved back to active.', secondUndo);
  await act(async () => {
    firstUpdate.resolve({ ...task, completed: true });
    await firstAction;
  });
  expect(onNotice).toHaveBeenLastCalledWith('Task completed.', firstUndo);
  expect(onUpdated).toHaveBeenCalledTimes(2);
  expect(onUpdated).toHaveBeenLastCalledWith({ ...task, completed: true });
  expect(result.current.pending).toEqual([]);
});

it.each([
  { timing: 'untimed', deadline: {}, reminder: null },
  { timing: 'midnight', deadline: { due_time: '00:00' }, reminder: 0 },
])(
  'duplicates a completed $timing occurrence with its tags but without its schedule or completion',
  async ({ deadline, reminder }) => {
    vi.mocked(api.create).mockResolvedValue({ ...task, id: 'copy' });
    const { result } = mount();
    await act(async () => {
      await result.current.duplicate({
        ...occurrence,
        due_date: '2098-01-01',
        completed: true,
        reminder: reminder ?? undefined,
        tag_ids: ['work', 'home'],
        ...deadline,
      });
    });
    expect(api.create).toHaveBeenCalledExactlyOnceWith(
      {
        workspace_id: task.workspace_id,
        title: task.title,
        description: task.description,
        priority: task.priority,
        due_date: '2098-01-01',
        reminder,
        ...deadline,
        tag_ids: ['work', 'home'],
      },
      expect.any(String),
    );
    expect(onDuplicated).toHaveBeenCalledExactlyOnceWith({ ...task, id: 'copy' });
    expect(onUpdated).not.toHaveBeenCalled();
    expect(onNotice).toHaveBeenCalledWith(
      'Task duplicated.',
      vi.mocked(api.create).mock.calls[0][1],
    );
  },
);

it.each([
  {
    action: 'toggle',
    request: api.update,
    saved: { ...task, completed: true },
    onSaved: onUpdated,
    notice: 'Task completed.',
    fallback: "We couldn't update your task.",
  },
  {
    action: 'duplicate',
    request: api.create,
    saved: { ...task, id: 'copy' },
    onSaved: onDuplicated,
    notice: 'Task duplicated.',
    fallback: "We couldn't duplicate your task.",
  },
] as const)(
  'reports failed $action attempts and publishes a change and undo notice only on success',
  async ({ action, request, saved, onSaved, notice, fallback }) => {
    vi.mocked(request)
      .mockRejectedValueOnce(null)
      .mockRejectedValueOnce(new Error('Task quota reached.'))
      .mockResolvedValueOnce(saved);
    const { result } = mount();
    for (const message of [fallback, 'Task quota reached.']) {
      await act(async () => {
        await result.current[action](task);
      });
      expect(onError).toHaveBeenLastCalledWith(message);
      expect(onUpdated).not.toHaveBeenCalled();
      expect(onDuplicated).not.toHaveBeenCalled();
      expect(onNotice).not.toHaveBeenCalled();
      expect(result.current.pending).toEqual([]);
    }
    await act(async () => {
      await result.current[action](task);
    });
    expect(onError).toHaveBeenLastCalledWith('');
    expect(onSaved).toHaveBeenCalledExactlyOnceWith(saved);
    expect(onNotice).toHaveBeenCalledExactlyOnceWith(notice, expect.any(String));
  },
);

it('does not replace a newer undo token when a completion animation finishes', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('matchMedia', () => ({ matches: true }));
  const completed = { ...task, completed: true };
  const second = { ...task, id: 'second' };
  vi.mocked(api.update).mockResolvedValueOnce(completed).mockResolvedValueOnce(second);
  const { result } = mount();
  let first!: Promise<void>;
  await act(async () => {
    first = result.current.toggle(task);
    await result.current.toggle({ ...second, completed: true });
  });
  const [[, , firstUndo], [, , secondUndo]] = vi.mocked(api.update).mock.calls;
  expect(secondUndo).toBeTruthy();
  expect(secondUndo).not.toBe(firstUndo);
  expect(result.current.completing).toEqual([task.id]);
  expect(onUpdated).toHaveBeenCalledExactlyOnceWith(second);
  expect(onNotice).toHaveBeenNthCalledWith(1, 'Task completed.', firstUndo);
  expect(onNotice).toHaveBeenLastCalledWith('Task moved back to active.', secondUndo);

  await act(async () => {
    await vi.runOnlyPendingTimersAsync();
    await first;
  });
  expect(result.current.completing).toEqual([]);
  expect(onUpdated).toHaveBeenLastCalledWith(completed);
  expect(onNotice).toHaveBeenCalledTimes(2);
  expect(onNotice).toHaveBeenLastCalledWith('Task moved back to active.', secondUndo);
});

it.each([
  { enabled: false, time: '08:44:59', reminder: 0, expected: null },
  { enabled: true, time: '08:44:59', reminder: 15, expected: 15 },
  { enabled: true, time: '08:45:00', reminder: 15, expected: null },
  { enabled: true, time: '09:00:01', reminder: 0, expected: null },
] as const)(
  'copies only future, enabled reminders at $time (enabled=$enabled)',
  async ({ enabled, time, reminder, expected }) => {
    const due_date = '2027-02-01';
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(`${due_date}T${time}Z`));
    vi.mocked(api.create).mockResolvedValue({ ...task, id: 'copy' });
    const { result } = mount(enabled);
    await act(async () => {
      await result.current.duplicate({ ...task, due_date, due_time: '09:00', reminder });
    });
    expect(api.create).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ due_date, due_time: '09:00', reminder: expected }),
      expect.any(String),
    );
    expect(onNotice).toHaveBeenCalledExactlyOnceWith(
      expected === null ? 'Task duplicated without its unavailable reminder.' : 'Task duplicated.',
      expect.any(String),
    );
  },
);
