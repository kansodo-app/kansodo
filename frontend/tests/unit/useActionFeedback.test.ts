import { act, renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { useActionFeedback } from '../../src/shared/useActionFeedback';
import { deferred } from './setup';

it('allows only one action until the pending submission finishes', async () => {
  const { promise, resolve } = deferred<void>();
  const action = vi.fn(() => promise);
  const onNotice = vi.fn();
  const { result } = renderHook(() => useActionFeedback(onNotice));
  let pending!: Promise<void>;
  act(() => {
    pending = result.current.perform(action, 'Saved.');
    void result.current.perform(action, 'Duplicate.');
  });
  expect(action).toHaveBeenCalledOnce();
  expect(result.current.busy).toBe(true);
  await act(async () => {
    resolve();
    await pending;
  });
  expect(result.current.busy).toBe(false);
  expect(onNotice).toHaveBeenCalledExactlyOnceWith('Saved.');
});

it('clears errors on retry and allows a new submission after failure', async () => {
  const onNotice = vi.fn();
  const { result } = renderHook(() => useActionFeedback(onNotice));
  await act(async () => {
    await result.current.perform(async () => {
      throw new Error('Unavailable.');
    });
  });
  expect(result.current.error).toBe('Unavailable.');
  expect(result.current.busy).toBe(false);
  await act(async () => {
    await result.current.perform(async () => {}, 'Saved.');
  });
  expect(result.current.error).toBe('');
  expect(onNotice).toHaveBeenCalledExactlyOnceWith('Saved.');
});

it('uses the supplied fallback for non-Error failures', async () => {
  const onNotice = vi.fn();
  const { result } = renderHook(() => useActionFeedback(onNotice));
  await act(async () => {
    await result.current.perform(
      async () => {
        throw null;
      },
      '',
      "We couldn't save.",
    );
  });
  expect(result.current.error).toBe("We couldn't save.");
  expect(onNotice).not.toHaveBeenCalled();
  expect(result.current.busy).toBe(false);
});
