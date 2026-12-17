import type { ReactNode } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider, useAuth } from './AuthContext';
import { ApiError, type User } from '@/api/client';
import { watchViewerLogin } from '@/viewer/loginLifecycle';

const mocks = vi.hoisted(() => ({
  fetchUser: vi.fn(),
  login: vi.fn(),
  update: vi.fn(),
  remove: vi.fn(),
  revokePreparer: vi.fn(),
}));
vi.mock('@/api/preparer', () => ({ revokePreparerSession: mocks.revokePreparer }));
vi.mock('@/api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/client')>()),
  fetchCurrentUser: mocks.fetchUser,
  loginUser: mocks.login,
  updateCurrentUser: mocks.update,
  deleteCurrentUser: mocks.remove,
}));

const user: User = {
  id: 'user-1',
  email: 'user@example.com',
  firstName: 'First',
  lastName: 'User',
  isAdmin: false,
  createdAt: '2026-01-01',
  updatedAt: '2026-01-01',
};
const wrapper = ({ children }: { children: ReactNode }) => <AuthProvider>{children}</AuthProvider>;
const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
};

beforeEach(() => {
  vi.resetAllMocks();
  window.localStorage.clear();
  window.localStorage.setItem('wfc_auth_token', 'old-token');
  mocks.fetchUser.mockResolvedValue({ user });
  mocks.revokePreparer.mockResolvedValue(true);
});

describe('authentication request races', () => {
  it('removes recalculation recovery immediately when the current refresh returns 401', async () => {
    mocks.fetchUser.mockResolvedValue({ user: { ...user, isAdmin: true } });
    const observedAfterAccessLoss: (string | null)[] = [];
    const { result } = renderHook(() => {
      const auth = useAuth();
      if (!auth.initializing && auth.token === null) observedAfterAccessLoss.push(window.sessionStorage.getItem('wfc.pathfinder.recalculation.pending.v1'));
      return auth;
    }, { wrapper });
    await waitFor(() => expect(result.current.user?.isAdmin).toBe(true));
    window.sessionStorage.setItem('wfc.pathfinder.recalculation.pending.v1', 'synthetic uncertain command');
    mocks.fetchUser.mockRejectedValueOnce(new ApiError(401, 'Expired current login'));
    await act(async () => result.current.refreshUser());
    expect(result.current.sessionEnded).toBe(true);
    expect(result.current.token).toBeNull(); expect(result.current.user).toBeNull();
    expect(window.sessionStorage.getItem('wfc.pathfinder.recalculation.pending.v1')).toBeNull();
    expect(observedAfterAccessLoss.length).toBeGreaterThan(0); expect(observedAfterAccessLoss.every(value => value === null)).toBe(true);
  });

  it('removes recalculation recovery before consumers observe administrator demotion', async () => {
    mocks.fetchUser.mockResolvedValue({ user: { ...user, isAdmin: true } });
    const observedAfterDemotion: (string | null)[] = [];
    const { result } = renderHook(() => {
      const auth = useAuth();
      if (auth.user && !auth.user.isAdmin) observedAfterDemotion.push(window.sessionStorage.getItem('wfc.pathfinder.recalculation.pending.v1'));
      return auth;
    }, { wrapper });
    await waitFor(() => expect(result.current.user?.isAdmin).toBe(true));
    window.sessionStorage.setItem('wfc.pathfinder.recalculation.pending.v1', 'synthetic uncertain command');
    mocks.fetchUser.mockResolvedValueOnce({ user: { ...user, isAdmin: false } });
    await act(async () => result.current.refreshUser());
    expect(result.current.token).toBe('old-token'); expect(result.current.user?.isAdmin).toBe(false);
    expect(window.sessionStorage.getItem('wfc.pathfinder.recalculation.pending.v1')).toBeNull();
    expect(observedAfterDemotion.length).toBeGreaterThan(0); expect(observedAfterDemotion.every(value => value === null)).toBe(true);
  });

  it('disposes locally before sending login revoke, clears credentials and reports a failed revoke honestly', async () => {
    const order: string[] = [];
    const unwatch = watchViewerLogin('old-token', () => order.push('dispose'));
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, options) => {
      order.push('revoke');
      expect(options?.headers).toEqual({ Authorization: 'Bearer old-token' });
      throw new TypeError('Offline');
    });
    const { result } = renderHook(useAuth, { wrapper });
    await waitFor(() => expect(result.current.initializing).toBe(false));
    window.sessionStorage.setItem('wfc.pathfinder.recalculation.pending.v1','private pending command');
    act(() => result.current.signOut());
    expect(order).toEqual(['dispose', 'revoke']);
    expect(result.current.token).toBeNull();
    expect(window.sessionStorage.getItem('wfc.pathfinder.recalculation.pending.v1')).toBeNull();
    expect(mocks.revokePreparer).toHaveBeenCalledWith('old-token');
    await waitFor(() => expect(result.current.viewerLogoutStatus).toBe('failed'));
    expect(fetch).toHaveBeenCalledWith('/api/viewer-sessions/revoke-login', expect.objectContaining({ method: 'POST' }));
    unwatch(); fetch.mockRestore();
  });

  it('responds to same-login cross-tab logout and ignores another login', async () => {
    const dispose = vi.fn();
    const unwatch = watchViewerLogin('old-token', dispose);
    const { result } = renderHook(useAuth, { wrapper });
    await waitFor(() => expect(result.current.initializing).toBe(false));
    window.sessionStorage.setItem('wfc.pathfinder.recalculation.pending.v1','private pending command');
    act(() => window.dispatchEvent(new StorageEvent('storage', { key: 'wfc_auth_token', oldValue: 'independent-token', newValue: null })));
    expect(result.current.token).toBe('old-token');
    expect(dispose).not.toHaveBeenCalled();
    expect(window.sessionStorage.getItem('wfc.pathfinder.recalculation.pending.v1')).not.toBeNull();
    act(() => window.dispatchEvent(new StorageEvent('storage', { key: 'wfc_auth_token', oldValue: 'old-token', newValue: null })));
    expect(result.current.token).toBeNull();
    expect(window.sessionStorage.getItem('wfc.pathfinder.recalculation.pending.v1')).toBeNull();
    expect(dispose).toHaveBeenCalledTimes(1);
    unwatch();
  });

  it('does not remove a newer independent login from storage when an old tab signs out', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 204 }));
    const { result } = renderHook(useAuth, { wrapper });
    await waitFor(() => expect(result.current.initializing).toBe(false));
    window.localStorage.setItem('wfc_auth_token', 'independent-login');
    act(() => result.current.signOut());
    expect(result.current.token).toBeNull();
    expect(window.localStorage.getItem('wfc_auth_token')).toBe('independent-login');
    await waitFor(() => expect(result.current.viewerLogoutStatus).toBe('acknowledged'));
  });
  it.each(['refresh', 'profile'] as const)(
    'does not restore a user when %s finishes after sign-out',
    async (operation) => {
      const { result } = renderHook(useAuth, { wrapper });
      await waitFor(() => expect(result.current.initializing).toBe(false));
      const pending = deferred<{ user: User }>();
      mocks.fetchUser.mockReturnValueOnce(pending.promise);
      mocks.update.mockReturnValueOnce(pending.promise);
      let action!: Promise<void>;
      act(() => {
        action =
          operation === 'refresh'
            ? result.current.refreshUser()
            : result.current.updateProfile({ firstName: 'Updated' });
      });
      act(() => result.current.signOut());
      await act(async () => {
        pending.resolve({ user });
        await action;
      });
      expect(result.current.user).toBeNull();
      expect(result.current.token).toBeNull();
      expect(window.localStorage.getItem('wfc_auth_token')).toBeNull();
    },
  );

  it('does not clear a new session when an old refresh fails with 401', async () => {
    const { result } = renderHook(useAuth, { wrapper });
    await waitFor(() => expect(result.current.initializing).toBe(false));
    const pending = deferred<{ user: User }>();
    mocks.fetchUser.mockReturnValueOnce(pending.promise);
    let refreshing!: Promise<void>;
    act(() => {
      refreshing = result.current.refreshUser();
    });
    act(() => result.current.signOut());
    const newUser = { ...user, id: 'user-2', email: 'second@example.com' };
    mocks.login.mockResolvedValue({ user: newUser, token: 'new-token' });
    mocks.fetchUser.mockResolvedValue({ user: newUser });
    await act(async () => result.current.signIn({ email: newUser.email, password: 'password' }));
    await act(async () => {
      pending.reject(new ApiError(401, 'Expired token'));
      await refreshing;
    });
    expect(result.current.user?.id).toBe('user-2');
    expect(result.current.token).toBe('new-token');
  });

  it('does not apply a pending sign-in after the session is signed out', async () => {
    const { result } = renderHook(useAuth, { wrapper });
    await waitFor(() => expect(result.current.initializing).toBe(false));
    const pending = deferred<{ user: User; token: string }>();
    mocks.login.mockReturnValueOnce(pending.promise);
    let signingIn!: Promise<void>;
    act(() => {
      signingIn = result.current.signIn({ email: user.email, password: 'password' });
    });
    act(() => result.current.signOut());
    await act(async () => {
      pending.resolve({ user, token: 'late-token' });
      await signingIn;
    });
    expect(result.current.user).toBeNull();
    expect(result.current.token).toBeNull();
  });
});
