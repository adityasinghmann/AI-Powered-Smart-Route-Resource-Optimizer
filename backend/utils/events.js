/**
 * Server-Sent Events hub: one-way server → browser notifications over plain HTTP.
 * - caps concurrent clients (each holds a socket),
 * - sends a comment heartbeat so proxies/load balancers don't drop idle streams,
 * - removes clients on close/error and never writes to an ended response,
 * - closes every stream on shutdown.
 */
export class EventHub {
  #clients = new Set();
  #heartbeat = null;
  #maxClients;

  constructor({ heartbeatMs = 25_000, maxClients = 100 } = {}) {
    this.#maxClients = maxClients;
    if (heartbeatMs > 0) {
      this.#heartbeat = setInterval(() => this.#writeAll(': ping\n\n'), heartbeatMs);
      this.#heartbeat.unref();
    }
  }

  get clientCount() {
    return this.#clients.size;
  }

  /** Express handler for GET /events */
  open = (req, res) => {
    if (this.#clients.size >= this.#maxClients) {
      res.status(503).json({ message: 'Too many event-stream clients' });
      return;
    }
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no'
    });
    res.write('retry: 5000\n\n'); // browser reconnect delay
    this.#clients.add(res);
    const remove = () => this.#clients.delete(res);
    req.on('close', remove);
    res.on('error', remove);
    this.#write(res, `event: connected\ndata: ${JSON.stringify({ timestamp: new Date().toISOString() })}\n\n`);
  };

  broadcast(event, payload) {
    this.#writeAll(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
  }

  close() {
    clearInterval(this.#heartbeat);
    for (const res of this.#clients) res.end();
    this.#clients.clear();
  }

  #writeAll(chunk) {
    for (const res of this.#clients) this.#write(res, chunk);
  }

  #write(res, chunk) {
    if (res.writableEnded || res.destroyed) {
      this.#clients.delete(res);
      return;
    }
    try {
      res.write(chunk);
    } catch {
      this.#clients.delete(res);
    }
  }
}
