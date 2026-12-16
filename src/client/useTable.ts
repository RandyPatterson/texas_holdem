import { useCallback, useEffect, useRef, useState } from 'react';
import { io, type Socket } from 'socket.io-client';
import type { CommandPayload, CommandResult, PlayerView } from '../shared/types';
import { newCommandId } from './api';
import { releaseSounds, sfx, suppressSounds } from './sound';

export type ConnectionState = 'connecting' | 'connected' | 'reconnecting' | 'superseded' | 'rejected' | 'full' | 'left';

/** Live table state over Socket.IO. Observers connect without a seat and receive a read-only view. */
export function useTable(invite: string, observer = false) {
  const [view, setView] = useState<PlayerView | null>(null);
  const [connection, setConnection] = useState<ConnectionState>('connecting');
  // True once an authoritative state has arrived on the current connection.
  const [synced, setSynced] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const socketRef = useRef<Socket | null>(null);
  const versionRef = useRef(0);
  const awaitingSnapshot = useRef(true);

  const accept = useCallback((next: PlayerView) => {
    // Ignore updates older than what we have (equal versions may carry connection changes).
    if (next.version < versionRef.current) return;
    versionRef.current = next.version;
    setView(next);
    setSynced(true);
    if (awaitingSnapshot.current) {
      awaitingSnapshot.current = false;
      releaseSounds();
    }
  }, []);

  useEffect(() => {
    let superseded = false;
    const socket = io({ auth: observer ? { invite, observer: true } : { invite }, reconnectionDelayMax: 5000 });
    socketRef.current = socket;

    socket.on('connect', () => {
      setConnection('connected');
      setSynced(false);
      // Always accept the first snapshot after (re)connecting, e.g. after a restore.
      versionRef.current = 0;
      awaitingSnapshot.current = true;
      suppressSounds();
    });
    socket.on('state', accept);
    socket.on('observer-full', () => {
      superseded = true; // do not reconnect
      setConnection('full');
    });
    socket.on('left', () => {
      superseded = true; // the seat is gone; do not reconnect
      setConnection('left');
      setSynced(false);
    });
    socket.on('superseded', () => {
      superseded = true;
      setConnection('superseded');
      setSynced(false);
    });
    socket.on('disconnect', (reason) => {
      setSynced(false);
      if (superseded) return;
      setConnection('reconnecting');
      // The client does not auto-reconnect after a server-initiated disconnect (e.g. restart).
      if (reason === 'io server disconnect') setTimeout(() => socket.connect(), 1000);
    });
    socket.on('connect_error', (err) => {
      if (err.message === 'left-table') {
        setConnection('left');
        socket.disconnect();
      } else if (err.message === 'not-seated' || err.message === 'invalid-table') {
        setConnection('rejected');
        socket.disconnect();
      } else {
        setConnection('reconnecting');
      }
    });
    return () => {
      socket.removeAllListeners();
      socket.disconnect();
    };
  }, [invite, observer, accept]);

  const resync = useCallback(() => {
    socketRef.current?.emit('sync', (v: PlayerView) => accept(v));
  }, [accept]);

  const send = useCallback(
    async (payload: CommandPayload): Promise<CommandResult | null> => {
      const socket = socketRef.current;
      if (!socket || pending) return null;
      const request = { commandId: newCommandId(), expectedVersion: versionRef.current, payload };
      setPending(true);
      setError(null);
      try {
        // Retrying with the same command id is safe: the server applies it at most once.
        for (let attempt = 0; attempt < 3; attempt++) {
          try {
            const result = (await socket.timeout(5000).emitWithAck('command', request)) as CommandResult;
            if (!result.ok) {
              setError(result.error);
              if (result.code !== 'stale') sfx.error();
              if (result.code === 'stale') resync();
            }
            return result;
          } catch {
            // Ack timed out; retry.
          }
        }
        setError('Could not reach the server. Your action may not have been applied yet.');
        return null;
      } finally {
        setPending(false);
      }
    },
    [pending, resync],
  );

  return { view, connection, synced, pending, error, send, clearError: () => setError(null) };
}
