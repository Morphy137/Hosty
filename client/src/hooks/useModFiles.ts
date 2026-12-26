import { useCallback, useEffect, useRef, useState } from 'react';
import {
  fetchModFiles,
  toggleModFile as apiToggleModFile,
  deleteModFile as apiDeleteModFile
} from '../api/daemonApi';
import type { ModFileInfo, SocketConnectionState } from '../types/daemon';

export interface ModFilesState {
  files: ModFileInfo[];
  filter: string;
  setFilter: (filter: string) => void;
  isLoading: boolean;
  toggleMod: (filename: string) => Promise<void>;
  deleteMod: (filename: string) => Promise<void>;
  refresh: () => Promise<void>;
}

const EMPTY_FILES: ModFileInfo[] = [];

export function useModFiles(
  connectionState: SocketConnectionState,
  activeInstanceId: string,
  onError: (error: unknown) => void,
  /** Changes whenever files are added outside the Mods tab (e.g. bridge install), so the list refetches. */
  refreshKey: string | number = ''
): ModFilesState {
  const [filesState, setFilesState] = useState<{ instanceId: string; files: ModFileInfo[] }>({
    instanceId: activeInstanceId,
    files: EMPTY_FILES
  });
  const [filterState, setFilterState] = useState<{ instanceId: string; value: string }>({
    instanceId: activeInstanceId,
    value: ''
  });
  const [loadingRequestId, setLoadingRequestId] = useState<number | null>(null);
  const requestIdRef = useRef(0);
  const activeInstanceIdRef = useRef(activeInstanceId);
  const onErrorRef = useRef(onError);

  useEffect(() => {
    activeInstanceIdRef.current = activeInstanceId;
  }, [activeInstanceId]);

  useEffect(() => {
    onErrorRef.current = onError;
  }, [onError]);

  const files = filesState.instanceId === activeInstanceId ? filesState.files : EMPTY_FILES;
  const filter = filterState.instanceId === activeInstanceId ? filterState.value : '';
  const isLoading = loadingRequestId !== null && filesState.instanceId === activeInstanceId;

  const setFilter = useCallback(
    (value: string) => {
      setFilterState({ instanceId: activeInstanceIdRef.current, value });
    },
    []
  );

  const refresh = useCallback(async () => {
    const requestedInstance = activeInstanceIdRef.current;
    if (!requestedInstance) {
      setFilesState({ instanceId: '', files: EMPTY_FILES });
      setLoadingRequestId(null);
      return;
    }
    const requestId = ++requestIdRef.current;
    setLoadingRequestId(requestId);
    try {
      const data = await fetchModFiles();
      if (requestId !== requestIdRef.current || activeInstanceIdRef.current !== requestedInstance) return;
      setFilesState({ instanceId: requestedInstance, files: data });
    } catch (err) {
      if (requestId === requestIdRef.current && activeInstanceIdRef.current === requestedInstance) {
        onErrorRef.current(err);
      }
    } finally {
      if (requestId === requestIdRef.current) setLoadingRequestId(null);
    }
  }, []);

  useEffect(() => {
    const requestId = ++requestIdRef.current;
    const requestedInstance = activeInstanceId;

    if (connectionState !== 'open' || !activeInstanceId) return;
    fetchModFiles()
      .then((data) => {
        if (requestId !== requestIdRef.current || activeInstanceIdRef.current !== requestedInstance) return;
        setFilesState({ instanceId: requestedInstance, files: data });
      })
      .catch((err) => {
        if (requestId === requestIdRef.current && activeInstanceIdRef.current === requestedInstance) {
          onErrorRef.current(err);
        }
      });
    return () => {
      if (requestId === requestIdRef.current) requestIdRef.current += 1;
    };
  }, [connectionState, activeInstanceId, refreshKey]);

  const toggleMod = useCallback(
    async (filename: string) => {
      const requestedInstance = activeInstanceIdRef.current;
      if (!requestedInstance) return;
      try {
        await apiToggleModFile(filename);
        if (activeInstanceIdRef.current === requestedInstance) await refresh();
      } catch (err) {
        if (activeInstanceIdRef.current === requestedInstance) onErrorRef.current(err);
      }
    },
    [refresh]
  );

  const deleteMod = useCallback(
    async (filename: string) => {
      const requestedInstance = activeInstanceIdRef.current;
      if (!requestedInstance) return;
      try {
        await apiDeleteModFile(filename);
        if (activeInstanceIdRef.current === requestedInstance) await refresh();
      } catch (err) {
        if (activeInstanceIdRef.current === requestedInstance) onErrorRef.current(err);
      }
    },
    [refresh]
  );

  return { files, filter, setFilter, isLoading, toggleMod, deleteMod, refresh };
}
