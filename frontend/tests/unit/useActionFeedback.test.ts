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

it.each([
  { failure: new Error('Unavailable.'), message: 'Unavailable.' },
  { failure: null, message: "We couldn't save." },
])(
  'shows "$message" until the next attempt and announces only a successful save',
  async ({ failure, message }) => {
    const onNotice = vi.fn();
    const { result } = renderHook(() => useActionFeedback(onNotice));
    await act(async () => {
      await result.current.perform(() => Promise.reject(failure), 'Saved.', "We couldn't save.");
    });
    expect(result.current.error).toBe(message);
    expect(result.current.busy).toBe(false);
    expect(onNotice).not.toHaveBeenCalled();

    await act(async () => {
      await result.current.perform(() => Promise.resolve(), 'Saved.');
    });
    expect(result.current.error).toBe('');
    expect(onNotice).toHaveBeenCalledExactlyOnceWith('Saved.');
  },
);
