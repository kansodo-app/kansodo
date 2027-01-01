import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { api } from '../../src/shared/api';
import type { Workspace } from '../../src/shared/contracts';
import { useWorkspaces } from '../../src/features/workspaces/useWorkspaces';
import { deferred } from './setup';
import { emptyPage } from './tasks';

vi.mock('../../src/shared/api', () => ({ api: { workspaces: vi.fn() } }));

const personal: Workspace = {
  id: 'personal',
  name: 'Personal',
  color: 'terracotta',
  icon: 'home',
  is_primary: true,
  open_count: 0,
};
const work: Workspace = { ...personal, id: 'work', name: 'Work', is_primary: false };

beforeEach(() => {
  vi.resetAllMocks();
});

it('opens and switches workspaces when browser storage is unavailable', async () => {
  const denied = () => {
    throw new DOMException('Storage denied', 'SecurityError');
  };
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(denied);
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(denied);
  vi.mocked(api.workspaces).mockResolvedValue([personal, work]);
  const { result } = renderHook(() => useWorkspaces(true, 'workspace', null, false));
  await waitFor(() => expect(result.current.workspaceId).toBe(personal.id));
  act(() => result.current.activate(work.id));
  expect(result.current.workspace).toEqual(work);
  expect(result.current.error).toBe('');
});

it('clears the old selection and ignores late refreshes from the previous account', async () => {
  const refresh = deferred<Workspace[]>();
  const nextAccount = deferred<Workspace[]>();
  const other = { ...personal, id: 'other-personal' };
  vi.mocked(api.workspaces)
    .mockResolvedValueOnce([personal])
    .mockReturnValueOnce(refresh.promise)
    .mockReturnValueOnce(nextAccount.promise);
  const { result, rerender } = renderHook(
    ({ storageKey, version }) => useWorkspaces(true, storageKey, null, false, version),
    { initialProps: { storageKey: 'alice', version: 0 } },
  );
  await waitFor(() => expect(result.current.workspaceId).toBe(personal.id));
  rerender({ storageKey: 'alice', version: 1 });
  const signal = vi.mocked(api.workspaces).mock.lastCall![0];
  rerender({ storageKey: 'bob', version: 1 });
  expect(signal?.aborted).toBe(true);
  expect(result.current.workspaces).toEqual([]);
  expect(result.current.workspaceId).toBe('');
  await act(async () => nextAccount.resolve([other]));
  expect(result.current.workspace).toEqual(other);

  await act(async () => refresh.resolve([personal, work]));
  expect(result.current.workspaces).toEqual([other]);
  expect(result.current.workspace).toEqual(other);
  expect(localStorage.getItem('alice')).toBe(personal.id);
  expect(localStorage.getItem('bob')).toBe(other.id);
});

it('aborts loading at logout and ignores a late workspace response', async () => {
  const { promise, resolve } = deferred<Workspace[]>();
  vi.mocked(api.workspaces).mockReturnValue(promise);
  const { result, rerender } = renderHook(
    ({ authenticated }) => useWorkspaces(authenticated, 'workspace', null, false),
    { initialProps: { authenticated: true } },
  );
  const signal = vi.mocked(api.workspaces).mock.calls[0][0];
  rerender({ authenticated: false });
  expect(signal?.aborted).toBe(true);
  await act(async () => resolve([personal]));
  expect(result.current.workspaces).toEqual([]);
  expect(result.current.workspaceId).toBe('');
});

it('keeps a selected workspace during refresh and falls back when it was deleted in another tab', async () => {
  vi.mocked(api.workspaces).mockResolvedValue([personal, work]);
  const { result, rerender } = renderHook(
    ({ refreshVersion }) => useWorkspaces(true, 'workspace', null, false, refreshVersion),
    { initialProps: { refreshVersion: 0 } },
  );
  await waitFor(() => expect(result.current.workspaceId).toBe(personal.id));
  act(() => result.current.activate(work.id));
  const refresh = deferred<Workspace[]>();
  vi.mocked(api.workspaces).mockReturnValueOnce(refresh.promise);
  rerender({ refreshVersion: 1 });
  expect(result.current.loading).toBe(false);
  expect(result.current.workspace).toEqual(work);
  const renamed = { ...work, name: 'Projects' };
  await act(async () => refresh.resolve([personal, renamed]));
  expect(result.current.workspace).toEqual(renamed);
  expect(result.current.workspaceId).toBe(work.id);
  vi.mocked(api.workspaces).mockResolvedValue([personal]);
  rerender({ refreshVersion: 2 });
  await waitFor(() => expect(result.current.workspaceId).toBe(personal.id));
  expect(result.current.workspaces).toEqual([personal]);
  expect(localStorage.getItem('workspace')).toBe(personal.id);
});

it('applies task counts to their original workspace after switching views', async () => {
  vi.mocked(api.workspaces).mockResolvedValue([personal, work]);
  const { result } = renderHook(() => useWorkspaces(true, 'workspace', null, false));
  await waitFor(() => expect(result.current.workspaceId).toBe(personal.id));
  const updatePersonal = result.current.updateWorkspaceCounts;
  act(() => result.current.activate(work.id));
  act(() => {
    updatePersonal({ ...emptyPage.counts, all: 3, open: 3, active: 2, paused: 1 });
    result.current.adjustOpenCount(personal.id, -1);
    result.current.adjustOpenCount(work.id, -1);
  });
  expect(result.current.workspaces).toEqual([{ ...personal, open_count: 2 }, work]);
});

it('keeps newer task counts when a workspace refresh arrives after a mutation', async () => {
  const refresh = deferred<Workspace[]>();
  vi.mocked(api.workspaces)
    .mockResolvedValueOnce([personal, work])
    .mockReturnValueOnce(refresh.promise);
  const { result, rerender } = renderHook(
    (version) => useWorkspaces(true, 'workspace', null, false, version),
    { initialProps: 0 },
  );
  await waitFor(() => expect(result.current.workspaceId).toBe(personal.id));
  rerender(1);
  act(() => result.current.adjustOpenCount(personal.id, 1));
  const renamed = { ...personal, name: 'Home' };
  const updated = { ...work, open_count: 4 };
  await act(async () => refresh.resolve([renamed, updated]));
  expect(result.current.workspaces).toEqual([{ ...renamed, open_count: 1 }, updated]);
});
