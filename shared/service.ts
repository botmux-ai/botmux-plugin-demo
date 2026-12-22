import { createServer } from 'node:http';

interface DemoServiceOptions {
  port: number;
  body: string;
}

/** HTTP service shape consumed by Core's built-in plugin supervisor. */
export function startDemoService({ port, body }: DemoServiceOptions): void {
  const startedAt = new Date().toISOString();
  const server = createServer((req, res) => {
    if (req.url === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, pid: process.pid, startedAt }));
      return;
    }
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end(body);
  });

  server.listen(port, '0.0.0.0');

  function shutdown(): void {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1000).unref();
  }

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
