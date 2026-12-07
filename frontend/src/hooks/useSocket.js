import { useEffect, useRef, useState } from 'react';
import { io } from 'socket.io-client';
import { getToken } from '../services/api';

/**
 * Live attendance feed.
 *
 * One socket per mounted consumer is wasteful but simple; in practice only the
 * admin overview and the employee dashboard subscribe. The server
 * authenticates the handshake with the same JWT as the REST API and puts the
 * socket in the right room, so we never filter events for authorisation on
 * the client.
 */
export function useSocket(handlers = {}, { enabled = true } = {}) {
  const [connected, setConnected] = useState(false);
  const handlersRef = useRef(handlers);

  // Keep the latest callbacks without re-opening the socket on every render.
  handlersRef.current = handlers;

  useEffect(() => {
    if (!enabled) return undefined;

    const token = getToken();
    if (!token) return undefined;

    const socket = io(import.meta.env.VITE_SOCKET_URL || '/', {
      auth: { token },
      transports: ['websocket', 'polling'],
      reconnectionAttempts: 8,
      reconnectionDelay: 1500,
    });

    socket.on('connect', () => setConnected(true));
    socket.on('disconnect', () => setConnected(false));
    socket.on('connect_error', () => setConnected(false));

    const events = [
      'attendance:clock_in',
      'attendance:clock_out',
      'attendance:updated',
      'attendance:reviewed',
    ];

    for (const event of events) {
      socket.on(event, (payload) => {
        handlersRef.current[event]?.(payload);
        handlersRef.current.onAny?.(event, payload);
      });
    }

    return () => {
      socket.removeAllListeners();
      socket.disconnect();
    };
  }, [enabled]);

  return { connected };
}
