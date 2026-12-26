import { useCallback, useEffect, useRef, useState } from 'react';
import {
  fetchInstances,
  selectInstance as apiSelectInstance,
  createInstance as apiCreateInstance,
  importInstance as apiImportInstance,
  deleteInstance as apiDeleteInstance,
  updateInstanceSettings as apiUpdateInstanceSettings,
  restartInstance as apiRestartInstance
} from '../api/daemonApi';
import type { InstanceInfo, InstanceSettings, SocketConnectionState } from '../types/daemon';
import { evictInstanceResourceCache } from './useCachedResource';

export interface InstancesState {
  instances: InstanceInfo[];
  activeId: string;
  activeInstance: InstanceInfo | null;
  isLoading: boolean;
  selectInstance: (id: string) => Promise<void>;
  createInstance: (id: string, name?: string, settings?: Partial<InstanceSettings>) => Promise<InstanceInfo>;
  updateSettings: (id: string, patch: Partial<InstanceSettings>) => Promise<InstanceInfo>;
  restartServer: (id: string) => Promise<void>;
  importInstance: (folderPath: string, name?: string, gameId?: string) => Promise<InstanceInfo>;
  deleteInstance: (id: string) => Promise<void>;
  refresh: () => Promise<void>;
}

export function useInstances(
  connectionState: SocketConnectionState,
  onError: (error: unknown) => void
): InstancesState {
  const [instances, setInstances] = useState<InstanceInfo[]>([]);
  const [activeId, setActiveId] = useState<string>('default');
  const [isLoading, setIsLoading] = useState(false);
  const refreshRequestIdRef = useRef(0);
  const selectRequestIdRef = useRef(0);

  const refresh = useCallback(async () => {
    const requestId = ++refreshRequestIdRef.current;
    setIsLoading(true);
    try {
      const res = await fetchInstances();
      if (requestId !== refreshRequestIdRef.current) return;
      setInstances(res.instances);
      setActiveId(res.activeId);
    } catch (err) {
      if (requestId === refreshRequestIdRef.current) onError(err);
    } finally {
      if (requestId === refreshRequestIdRef.current) setIsLoading(false);
    }
  }, [onError]);

  useEffect(() => {
    if (connectionState !== 'open') return;
    const requestId = ++refreshRequestIdRef.current;
    fetchInstances()
      .then((res) => {
        if (requestId !== refreshRequestIdRef.current) return;
        setInstances(res.instances);
        setActiveId(res.activeId);
      })
      .catch((err) => {
        if (requestId === refreshRequestIdRef.current) onError(err);
      });
    return () => {
      if (requestId === refreshRequestIdRef.current) refreshRequestIdRef.current += 1;
    };
  }, [connectionState, onError]);

  const selectInstance = useCallback(
    async (id: string) => {
      const selectId = ++selectRequestIdRef.current;
      refreshRequestIdRef.current += 1;
      try {
        await apiSelectInstance(id);
        if (selectId !== selectRequestIdRef.current) return;
        setActiveId(id);
        await refresh();
      } catch (err) {
        if (selectId === selectRequestIdRef.current) onError(err);
        throw err;
      }
    },
    [onError, refresh]
  );

  const createInstance = useCallback(
    async (id: string, name?: string, settings?: Partial<InstanceSettings>): Promise<InstanceInfo> => {
      try {
        const res = await apiCreateInstance(id, name, settings);
        await refresh();
        return res.instance;
      } catch (err) {
        onError(err);
        throw err;
      }
    },
    [onError, refresh]
  );

  const updateSettings = useCallback(
    async (id: string, patch: Partial<InstanceSettings>): Promise<InstanceInfo> => {
      try {
        const res = await apiUpdateInstanceSettings(id, patch);
        await refresh();
        return res.instance;
      } catch (err) {
        onError(err);
        throw err;
      }
    },
    [onError, refresh]
  );

  const restartServer = useCallback(
    async (id: string): Promise<void> => {
      try {
        await apiRestartInstance(id);
        await refresh();
      } catch (err) {
        onError(err);
        throw err;
      }
    },
    [onError, refresh]
  );

  const importInstance = useCallback(
    async (folderPath: string, name?: string, gameId?: string): Promise<InstanceInfo> => {
      try {
        const res = await apiImportInstance(folderPath, name, gameId);
        await refresh();
        return res.instance;
      } catch (err) {
        onError(err);
        throw err;
      }
    },
    [onError, refresh]
  );

  const deleteInstance = useCallback(
    async (id: string): Promise<void> => {
      try {
        await apiDeleteInstance(id);
        evictInstanceResourceCache(id);
        await refresh();
      } catch (err) {
        onError(err);
        throw err;
      }
    },
    [onError, refresh]
  );

  const activeInstance = instances.find((inst) => inst.id === activeId) ?? null;

  return {
    instances,
    activeId,
    activeInstance,
    isLoading,
    selectInstance,
    createInstance,
    updateSettings,
    restartServer,
    importInstance,
    deleteInstance,
    refresh
  };
}
