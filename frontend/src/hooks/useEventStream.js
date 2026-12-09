import { useEffect, useState } from 'react';

/**
 * Subscribes to the backend's Server-Sent Events stream.
 * EventSource reconnects automatically; we surface its state so the UI can show it.
 */
export function useEventStream(url, eventNames, onEvent) {
  const [status, setStatus] = useState('connecting');

  useEffect(() => {
    const source = new EventSource(url);
    const handlers = eventNames.map((name) => {
      const handler = (event) => {
        try {
          onEvent(name, JSON.parse(event.data));
        } catch {
          /* ignore malformed event */
        }
      };
      source.addEventListener(name, handler);
      return [name, handler];
    });
    source.addEventListener('connected', () => setStatus('connected'));
    source.onerror = () => setStatus(source.readyState === EventSource.CLOSED ? 'closed' : 'reconnecting');

    return () => {
      handlers.forEach(([name, handler]) => source.removeEventListener(name, handler));
      source.close();
    };
    // eventNames/onEvent are expected to be stable (module constants / useCallback).
  }, [url, eventNames, onEvent]);

  return status;
}
