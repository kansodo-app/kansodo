import { act, renderHook } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { useTaskOpener } from '../../src/features/tasks/TaskResult';
import { api } from '../../src/shared/api';
import { deferred } from './setup';
import { task } from './tasks';

vi.mock('../../src/shared/api', () => ({ api: { task: vi.fn() } }));

beforeEach(() => vi.resetAllMocks());

it('cancels a pending task lookup on navigation and ignores a late response', async () => {
  const reply = deferred<typeof task>();
  vi.mocked(api.task).mockReturnValue(reply.promise);
  const edit = vi.fn();
  const { result, unmount } = renderHook(() => useTaskOpener(edit));
  let pending!: Promise<void>;
  act(() => {
    pending = result.current.open(task.id);
    void result.current.open(task.id);
  });
  expect(api.task).toHaveBeenCalledOnce();
  const [, signal] = vi.mocked(api.task).mock.calls[0];
  expect(signal?.aborted).toBe(false);
  unmount();
  expect(signal?.aborted).toBe(true);
  reply.resolve(task);
  await pending;
  expect(edit).not.toHaveBeenCalled();
});

it('clears lookup errors on retry and opens only the newly requested task', async () => {
  const retry = deferred<typeof task>();
  vi.mocked(api.task)
    .mockRejectedValueOnce(new Error('Task no longer available.'))
    .mockReturnValueOnce(retry.promise);
  const edit = vi.fn();
  const { result } = renderHook(() => useTaskOpener(edit));
  await act(() => result.current.open('deleted'));
  expect(result.current.error).toBe('Task no longer available.');
  expect(result.current.busy).toBe(false);
  expect(edit).not.toHaveBeenCalled();

  let pending!: Promise<void>;
  act(() => {
    pending = result.current.open(task.id);
  });
  expect(api.task).toHaveBeenLastCalledWith(task.id, expect.any(AbortSignal));
  expect(result.current.error).toBe('');
  expect(result.current.busy).toBe(true);
  expect(edit).not.toHaveBeenCalled();
  await act(async () => {
    retry.resolve(task);
    await pending;
  });
  expect(edit).toHaveBeenCalledExactlyOnceWith(task);
  expect(result.current.busy).toBe(false);
});
