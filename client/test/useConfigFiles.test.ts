// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useConfigFiles } from '../src/hooks/useConfigFiles';

const fetchConfigFilesMock = vi.fn();
const fetchConfigEntriesMock = vi.fn();
const saveConfigEntriesMock = vi.fn();

vi.mock('../src/api/daemonApi', async () => {
  const actual = await vi.importActual<typeof import('../src/api/daemonApi')>('../src/api/daemonApi');
  return {
    ...actual,
    fetchConfigFiles: () => fetchConfigFilesMock(),
    fetchConfigEntries: (filePath: string) => fetchConfigEntriesMock(filePath),
    saveConfigEntries: (filePath: string, entries: unknown) => saveConfigEntriesMock(filePath, entries)
  };
});

describe('useConfigFiles', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('rethrows when saveConfigEntries fails so callers never show false success', async () => {
    const failure = new Error('disk full');
    fetchConfigFilesMock.mockResolvedValue([{ path: 'server.properties', format: 'properties', exists: true }]);
    fetchConfigEntriesMock.mockResolvedValue([{ key: 'motd', value: 'hi', type: 'string' }]);
    saveConfigEntriesMock.mockRejectedValue(failure);
    const onError = vi.fn();

    const { result } = renderHook(() => useConfigFiles('open', 'srv-1', onError));
    await waitFor(() => expect(result.current.entries).toHaveLength(1));

    await expect(result.current.save()).rejects.toThrow('disk full');
    expect(onError).toHaveBeenCalledWith(failure);
  });

  it('clears entries and selectedPath when switching to an instance with no config files', async () => {
    fetchConfigFilesMock
      .mockResolvedValueOnce([{ path: 'server.properties', format: 'properties', exists: true }])
      .mockResolvedValueOnce([]);
    fetchConfigEntriesMock.mockResolvedValue([{ key: 'motd', value: 'hi', type: 'string' }]);
    const onError = vi.fn();

    const { result, rerender } = renderHook(
      ({ instanceId }) => useConfigFiles('open', instanceId, onError),
      { initialProps: { instanceId: 'srv-1' } }
    );
    await waitFor(() => expect(result.current.entries).toHaveLength(1));

    rerender({ instanceId: 'srv-2' });
    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current.files).toEqual([]);
    expect(result.current.selectedPath).toBe('');
    expect(result.current.entries).toEqual([]);
  });
});
