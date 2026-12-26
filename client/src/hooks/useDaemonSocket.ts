import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { getDaemonWsUrl } from '../config/daemon';
import {
  INITIAL_DAEMON_SOCKET_STATE,
  daemonSocketReducer,
  parseDaemonMessage,
  type DaemonSocketState
} from '../state/daemonSocketReducer';
import type { DaemonAction, ServerStatus, SocketConnectionState } from '../types/daemon';
import { computeBackoffDelay } from '../utils/backoff';

export interface DaemonSocket extends DaemonSocketState {
  connectionState: SocketConnectionState;
  /** Sends an action to the daemon. Returns false when the socket is not open. */
  sendAction: (action: DaemonAction, data?: unknown) => boolean;
  clearError: () => void;
  clearInventory: () => void;
  resetProvisionLogs: (lines: string[]) => void;
  /** `keepLive`: keep metrics and players already received (first view after connecting). */
  resetInstanceView: (lines: string[], status: ServerStatus, keepLive?: boolean) => void;
  /** Prepends fetched history behind any live lines that arrived while fetching. */
  mergeConsoleBuffer: (lines: string[], status?: ServerStatus) => void;
  setConsoleLimit: (limit: number) => void;
  /** Empties the console view (the daemon keeps its own buffer). */
  clearConsole: () => void;
}

/** Maintains a WebSocket connection to the daemon with automatic exponential-backoff reconnects. */
export function useDaemonSocket(url: string = getDaemonWsUrl()): DaemonSocket {
  const [state, dispatch] = useReducer(daemonSocketReducer, INITIAL_DAEMON_SOCKET_STATE);
  const [connectionState, setConnectionState] = useState<SocketConnectionState>('connecting');
  const socketRef = useRef<WebSocket | null>(null);
  const pendingConsoleRef = useRef<string[]>([]);
  const rafRef = useRef<number | null>(null);

  const flushConsole = useCallback(() => {
    rafRef.current = null;
    if (pendingConsoleRef.current.length === 0) return;
    const batch = pendingConsoleRef.current;
    pendingConsoleRef.current = [];
    dispatch({ kind: 'appendConsoleBatch', lines: batch });
  }, []);

  const cancelPendingConsole = useCallback(() => {
    pendingConsoleRef.current = [];
    if (rafRef.current !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  }, []);

  useEffect(() => {
    let disposed = false;
    let reconnectAttempt = 0;
    let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
    let currentSocket: WebSocket | null = null;

    const scheduleReconnect = () => {
      const delay = computeBackoffDelay(reconnectAttempt);
      reconnectAttempt += 1;
      reconnectTimer = setTimeout(() => {
        setConnectionState('connecting');
        connect();
      }, delay);
    };

    const connect = () => {
      if (disposed) return;
      const socket = new WebSocket(url);
      currentSocket = socket;
      socketRef.current = socket;

      socket.onopen = () => {
        reconnectAttempt = 0;
        setConnectionState('open');
      };

      socket.onmessage = (event: MessageEvent<string>) => {
        const message = parseDaemonMessage(event.data);
        if (!message) return;
        if (message.type === 'CONSOLE') {
          pendingConsoleRef.current.push(message.payload);
          if (typeof requestAnimationFrame === 'function') {
            if (rafRef.current === null) rafRef.current = requestAnimationFrame(flushConsole);
          } else {
            flushConsole();
          }
          return;
        }
        dispatch({ kind: 'message', message });
      };

      socket.onclose = () => {
        if (socketRef.current === socket) socketRef.current = null;
        if (disposed) return;
        cancelPendingConsole();
        setConnectionState('closed');
        scheduleReconnect();
      };
    };

    connect();

    return () => {
      disposed = true;
      clearTimeout(reconnectTimer);
      cancelPendingConsole();
      currentSocket?.close();
      socketRef.current = null;
    };
  }, [url, flushConsole, cancelPendingConsole]);

  const sendAction = useCallback((action: DaemonAction, data?: unknown) => {
    const socket = socketRef.current;
    if (!socket || socket.readyState !== WebSocket.OPEN) return false;
    socket.send(JSON.stringify({ action, data }));
    return true;
  }, []);

  const clearError = useCallback(() => dispatch({ kind: 'clearError' }), []);
  const clearInventory = useCallback(() => dispatch({ kind: 'clearInventory' }), []);
  const resetProvisionLogs = useCallback(
    (lines: string[]) => dispatch({ kind: 'resetProvisionLogs', lines }),
    []
  );

  const resetInstanceView = useCallback(
    (lines: string[], status: ServerStatus, keepLive?: boolean) => {
      cancelPendingConsole();
      dispatch({ kind: 'resetInstanceView', lines, status, keepLive });
    },
    [cancelPendingConsole]
  );

  const mergeConsoleBuffer = useCallback(
    (lines: string[], status?: ServerStatus) => {
      flushConsole();
      dispatch({ kind: 'mergeConsoleBuffer', lines, status });
    },
    [flushConsole]
  );

  const setConsoleLimit = useCallback((limit: number) => dispatch({ kind: 'setConsoleLimit', limit }), []);
  const clearConsole = useCallback(() => {
    cancelPendingConsole();
    dispatch({ kind: 'clearConsole' });
  }, [cancelPendingConsole]);

  return {
    ...state,
    connectionState,
    sendAction,
    clearError,
    clearInventory,
    resetProvisionLogs,
    resetInstanceView,
    mergeConsoleBuffer,
    setConsoleLimit,
    clearConsole
  };
}
