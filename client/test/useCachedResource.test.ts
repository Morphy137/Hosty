// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import {
  clearResourceCache,
  evictInstanceResourceCache,
  useCachedResource
} from '../src/hooks/useCachedResource';

describe('useCachedResource', () => {
  afterEach(() => clearResourceCache());

  it('shows the cached value at once when a view mounts again, then refreshes it', async () => {
    let answer = 'first';
    const first = renderHook(() => useCachedResource('backups:a', async () => answer));
    expect(first.result.current.isLoading).toBe(true);
    await waitFor(() => expect(first.result.current.data).toBe('first'));
    first.unmount();

    answer = 'second';
    const again = renderHook(() => useCachedResource('backups:a', async () => answer));
    // No empty frame: the previous value is there before the new answer.
    expect(again.result.current.data).toBe('first');
    expect(again.result.current.isLoading).toBe(false);
    await waitFor(() => expect(again.result.current.data).toBe('second'));
  });

  it("never shows one key's data under another key", async () => {
    const { result, rerender } = renderHook(({ key }) => useCachedResource(key, async () => key), {
      initialProps: { key: 'backups:a' }
    });
    await waitFor(() => expect(result.current.data).toBe('backups:a'));
    rerender({ key: 'backups:b' });
    expect(result.current.data).toBeUndefined();
    await waitFor(() => expect(result.current.data).toBe('backups:b'));
    await act(async () => result.current.refresh());
    expect(result.current.data).toBe('backups:b');
  });

  it('returns isLoading false when key is null', () => {
    const { result } = renderHook(() => useCachedResource<string>(null, async () => 'x'));
    expect(result.current.isLoading).toBe(false);
    expect(result.current.data).toBeUndefined();
  });

  it('ignores stale responses across rapid A -> B -> A key transitions', async () => {
    let resolveFirstA!: (value: string) => void;
    let resolveSecondA!: (value: string) => void;
    let call = 0;

    const fetcher = (key: string | null) => {
      if (key === 'a') {
        call += 1;
        if (call === 1) return new Promise<string>((resolve) => { resolveFirstA = resolve; });
        return new Promise<string>((resolve) => { resolveSecondA = resolve; });
      }
      return Promise.resolve('b-value');
    };

    const { result, rerender } = renderHook(({ key }) => useCachedResource(key, () => fetcher(key)), {
      initialProps: { key: 'a' as string | null }
    });

    rerender({ key: 'b' });
    await waitFor(() => expect(result.current.data).toBe('b-value'));

    rerender({ key: 'a' });
    await act(async () => {
      resolveSecondA('fresh-a');
    });
    await waitFor(() => expect(result.current.data).toBe('fresh-a'));

    await act(async () => {
      resolveFirstA('stale-a');
    });
    expect(result.current.data).toBe('fresh-a');
  });

  it('evicts cached entries for a deleted instance', async () => {
    const first = renderHook(() => useCachedResource('backups:srv-1', async () => 'cached'));
    await waitFor(() => expect(first.result.current.data).toBe('cached'));
    first.unmount();

    evictInstanceResourceCache('srv-1');

    const second = renderHook(() => useCachedResource('backups:srv-1', async () => 'fresh'));
    expect(second.result.current.data).toBeUndefined();
    await waitFor(() => expect(second.result.current.data).toBe('fresh'));
  });
});
