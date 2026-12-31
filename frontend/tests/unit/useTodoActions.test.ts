import { act, renderHook } from '@testing-library/react';
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { api } from '../../src/shared/api';
import type { Todo } from '../../src/shared/contracts';
import { useTodoActions } from '../../src/features/tasks/useTodoActions';
import { deferred } from './setup';
import { occurrence, todo } from './todos';

vi.mock('../../src/shared/api', () => ({ api: { update: vi.fn(), create: vi.fn() } }));

const onUpdated = vi.fn();
const onDuplicated = vi.fn();
const onError = vi.fn();
const onNotice = vi.fn();

function mount() {
  return renderHook(() => useTodoActions(onUpdated, onDuplicated, onError, onNotice));
}

beforeEach(() => vi.resetAllMocks());

it('blocks repeated and conflicting actions on the same task before rendering', async () => {
  const { promise, resolve: finish } = deferred<Todo>();
  vi.mocked(api.update).mockReturnValue(promise);
  const { result } = mount();
  let pending!: Promise<void>;
  act(() => {
    pending = result.current.toggle(todo);
    void result.current.toggle(todo);
    void result.current.duplicate(todo);
  });
  expect(api.update).toHaveBeenCalledExactlyOnceWith(todo, { completed: true }, expect.any(String));
  expect(api.create).not.toHaveBeenCalled();
  expect(result.current.pending).toEqual([todo.id]);
  const updated = { ...todo, completed: true };
  await act(async () => {
    finish(updated);
    await pending;
  });
  expect(onUpdated).toHaveBeenCalledExactlyOnceWith(updated);
  expect(onNotice).toHaveBeenCalledWith('Task completed.', expect.any(String));
  expect(result.current.pending).toEqual([]);
});

it('keeps the first task pending when a second task finishes first', async () => {
  const firstUpdate = deferred<Todo>();
  const secondUpdate = deferred<Todo>();
  vi.mocked(api.update)
    .mockReturnValueOnce(firstUpdate.promise)
    .mockReturnValueOnce(secondUpdate.promise);
  const second = { ...todo, id: 'second', completed: true };
  const { result } = mount();
  let firstAction!: Promise<void>;
  let secondAction!: Promise<void>;
  act(() => {
    firstAction = result.current.toggle(todo);
    secondAction = result.current.toggle(second);
  });
  const [[, , firstUndo], [, , secondUndo]] = vi.mocked(api.update).mock.calls;
  expect(firstUndo).toBeTruthy();
  expect(secondUndo).toBeTruthy();
  expect(secondUndo).not.toBe(firstUndo);
  expect(result.current.pending).toEqual([todo.id, second.id]);
  await act(async () => {
    secondUpdate.resolve({ ...second, completed: false });
    await secondAction;
  });
  expect(result.current.pending).toEqual([todo.id]);
  expect(onUpdated).toHaveBeenCalledExactlyOnceWith({ ...second, completed: false });
  expect(onNotice).toHaveBeenLastCalledWith('Task moved back to active.', secondUndo);
  await act(async () => {
    firstUpdate.resolve({ ...todo, completed: true });
    await firstAction;
  });
  expect(onNotice).toHaveBeenLastCalledWith('Task completed.', firstUndo);
  expect(onUpdated).toHaveBeenCalledTimes(2);
  expect(onUpdated).toHaveBeenLastCalledWith({ ...todo, completed: true });
  expect(result.current.pending).toEqual([]);
});

it.each([
  { timing: 'untimed', deadline: {}, reminder: null },
  { timing: 'midnight', deadline: { due_time: '00:00' }, reminder: 0 },
])(
  'duplicates a completed $timing occurrence with its tags but without its schedule or completion',
  async ({ deadline, reminder }) => {
    vi.mocked(api.create).mockResolvedValue({ ...todo, id: 'copy' });
    const { result } = mount();
    await act(async () => {
      await result.current.duplicate({
        ...occurrence,
        completed: true,
        reminder,
        tag_ids: ['work', 'home'],
        ...deadline,
      });
    });
    expect(api.create).toHaveBeenCalledExactlyOnceWith(
      {
        workspace_id: todo.workspace_id,
        title: todo.title,
        description: todo.description,
        priority: todo.priority,
        due_date: todo.due_date,
        reminder,
        ...deadline,
        tag_ids: ['work', 'home'],
      },
      expect.any(String),
    );
    expect(onDuplicated).toHaveBeenCalledExactlyOnceWith({ ...todo, id: 'copy' });
    expect(onUpdated).not.toHaveBeenCalled();
    expect(onNotice).toHaveBeenCalledWith(
      'Task duplicated.',
      vi.mocked(api.create).mock.calls[0][1],
    );
  },
);

it.each([
  ['toggle', api.update, { ...todo, completed: true }, onUpdated, 'Task completed.'],
  ['duplicate', api.create, { ...todo, id: 'copy' }, onDuplicated, 'Task duplicated.'],
] as const)(
  'allows retry after a failed %s without publishing a change or undo notice',
  async (action, request, saved, onSaved, notice) => {
    vi.mocked(request)
      .mockRejectedValueOnce(new Error('Task quota reached.'))
      .mockResolvedValueOnce(saved);
    const { result } = mount();
    await act(async () => {
      await result.current[action](todo);
    });
    expect(onError).toHaveBeenLastCalledWith('Task quota reached.');
    expect(onUpdated).not.toHaveBeenCalled();
    expect(onDuplicated).not.toHaveBeenCalled();
    expect(onNotice).not.toHaveBeenCalled();
    expect(result.current.pending).toEqual([]);
    await act(async () => {
      await result.current[action](todo);
    });
    expect(onError).toHaveBeenLastCalledWith('');
    expect(onSaved).toHaveBeenCalledExactlyOnceWith(saved);
    expect(onNotice).toHaveBeenCalledExactlyOnceWith(notice, expect.any(String));
  },
);

it.each(['toggle', 'duplicate'] as const)(
  'uses an action-specific fallback for a non-Error %s failure',
  async (action) => {
    vi.mocked(api.update).mockRejectedValue(null);
    vi.mocked(api.create).mockRejectedValue(null);
    const { result } = mount();
    await act(async () => {
      await result.current[action](todo);
    });
    expect(onError).toHaveBeenLastCalledWith(
      action === 'toggle' ? 'We couldn’t update your task.' : 'We couldn’t duplicate your task.',
    );
    expect(result.current.pending).toEqual([]);
  },
);

it('does not replace a newer undo token when a completion animation finishes', async () => {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  vi.stubGlobal('matchMedia', () => ({ matches: true }));
  const completed = { ...todo, completed: true };
  const second = { ...todo, id: 'second' };
  vi.mocked(api.update).mockResolvedValueOnce(completed).mockResolvedValueOnce(second);
  const { result } = mount();
  let first!: Promise<void>;
  await act(async () => {
    first = result.current.toggle(todo);
    await result.current.toggle({ ...second, completed: true });
  });
  const [[, , firstUndo], [, , secondUndo]] = vi.mocked(api.update).mock.calls;
  expect(secondUndo).toBeTruthy();
  expect(secondUndo).not.toBe(firstUndo);
  expect(result.current.completing).toEqual([todo.id]);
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
