import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchConfigEntries, fetchConfigFiles, saveConfigEntries } from '../api/daemonApi';
import type { ConfigEntry, ConfigFileInfo, ConfigValue, SocketConnectionState } from '../types/daemon';
import { updateEntryValue } from '../utils/configEntries';

export interface ConfigFilesState {
  files: ConfigFileInfo[];
  selectedPath: string;
  selectFile: (path: string) => void;
  entries: ConfigEntry[];
  filter: string;
  setFilter: (filter: string) => void;
  updateEntry: (key: string, value: ConfigValue) => void;
  save: () => Promise<void>;
  /** Selected file is declared by the game but not created yet (before the first server start). */
  isMissing: boolean;
}

const EMPTY_FILES: ConfigFileInfo[] = [];
const EMPTY_ENTRIES: ConfigEntry[] = [];

/** Loads the config files a game declares and edits the selected one; reloads when the server changes. */
export function useConfigFiles(
  connectionState: SocketConnectionState,
  activeInstanceId: string,
  onError: (error: unknown) => void
): ConfigFilesState {
  const [filesState, setFilesState] = useState<{ instanceId: string; files: ConfigFileInfo[]; selectedPath: string }>({
    instanceId: activeInstanceId,
    files: EMPTY_FILES,
    selectedPath: ''
  });
  const [entriesState, setEntriesState] = useState<{
    instanceId: string;
    path: string;
    entries: ConfigEntry[];
    isMissing: boolean;
  }>({
    instanceId: activeInstanceId,
    path: '',
    entries: EMPTY_ENTRIES,
    isMissing: false
  });
  const [filterState, setFilterState] = useState<{ instanceId: string; value: string }>({
    instanceId: activeInstanceId,
    value: ''
  });
  const filesRequestIdRef = useRef(0);
  const entriesRequestIdRef = useRef(0);
  const activeInstanceIdRef = useRef(activeInstanceId);
  const onErrorRef = useRef(onError);

  useEffect(() => {
    activeInstanceIdRef.current = activeInstanceId;
  }, [activeInstanceId]);

  useEffect(() => {
    onErrorRef.current = onError;
  }, [onError]);

  const files = filesState.instanceId === activeInstanceId ? filesState.files : EMPTY_FILES;
  const selectedPath = filesState.instanceId === activeInstanceId ? filesState.selectedPath : '';
  const selected = files.find((file) => file.path === selectedPath);
  const entriesMatch = entriesState.instanceId === activeInstanceId && entriesState.path === selectedPath && selected !== undefined;
  const entries = entriesMatch ? entriesState.entries : EMPTY_ENTRIES;
  const isMissing = selected?.exists === false || (entriesMatch ? entriesState.isMissing : false);
  const filter = filterState.instanceId === activeInstanceId ? filterState.value : '';

  const selectFile = useCallback((path: string) => {
    setFilesState((current) => ({ ...current, instanceId: activeInstanceIdRef.current, selectedPath: path }));
  }, []);

  const setFilter = useCallback((value: string) => {
    setFilterState({ instanceId: activeInstanceIdRef.current, value });
  }, []);

  useEffect(() => {
    const requestId = ++filesRequestIdRef.current;
    entriesRequestIdRef.current += 1;
    const requestedInstance = activeInstanceId;

    if (connectionState !== 'open' || !activeInstanceId) return;
    fetchConfigFiles()
      .then((list) => {
        if (requestId !== filesRequestIdRef.current || activeInstanceIdRef.current !== requestedInstance) return;
        setFilesState((current) => {
          const prevSelected = current.instanceId === requestedInstance ? current.selectedPath : '';
          const nextSelected = list.length === 0 ? '' : list.some((file) => file.path === prevSelected) ? prevSelected : list[0].path;
          return { instanceId: requestedInstance, files: list, selectedPath: nextSelected };
        });
      })
      .catch((error: unknown) => {
        if (requestId === filesRequestIdRef.current && activeInstanceIdRef.current === requestedInstance) {
          onErrorRef.current(error);
        }
      });
    return () => {
      if (requestId === filesRequestIdRef.current) filesRequestIdRef.current += 1;
    };
  }, [connectionState, activeInstanceId]);

  useEffect(() => {
    const file = files.find((item) => item.path === selectedPath);
    const requestId = ++entriesRequestIdRef.current;
    const requestedInstance = activeInstanceId;
    if (!file || file.exists === false || connectionState !== 'open') return;

    fetchConfigEntries(file.path)
      .then((loaded) => {
        if (requestId !== entriesRequestIdRef.current || activeInstanceIdRef.current !== requestedInstance) return;
        setEntriesState({ instanceId: requestedInstance, path: file.path, entries: loaded, isMissing: false });
      })
      .catch((error: unknown) => {
        if (requestId === entriesRequestIdRef.current && activeInstanceIdRef.current === requestedInstance) {
          onErrorRef.current(error);
        }
      });
    return () => {
      if (requestId === entriesRequestIdRef.current) entriesRequestIdRef.current += 1;
    };
  }, [connectionState, activeInstanceId, files, selectedPath]);

  const updateEntry = useCallback(
    (key: string, value: ConfigValue) => {
      setEntriesState((previous) => ({
        ...previous,
        instanceId: activeInstanceIdRef.current,
        path: selectedPath,
        entries: updateEntryValue(previous.entries, key, value)
      }));
    },
    [selectedPath]
  );

  const save = useCallback(async () => {
    const requestedInstance = activeInstanceIdRef.current;
    if (!selectedPath || !requestedInstance) return;
    try {
      await saveConfigEntries(selectedPath, entries);
    } catch (error) {
      if (activeInstanceIdRef.current === requestedInstance) onErrorRef.current(error);
      throw error;
    }
  }, [entries, selectedPath]);

  return { files, selectedPath, selectFile, entries, filter, setFilter, updateEntry, save, isMissing };
}
