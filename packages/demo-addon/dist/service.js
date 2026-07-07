import { createServer } from 'node:http';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

if (process.argv.includes('--check')) {
  process.exit(0);
}

function argValue(flag) {
  const index = process.argv.indexOf(flag);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

const port = Number(argValue('--port') ?? process.env.PORT ?? 9356);
const startedAt = new Date().toISOString();
const statePath = join(process.cwd(), 'service-state.json');

writeFileSync(statePath, JSON.stringify({ pid: process.pid, startedAt, cwd: process.cwd() }, null, 2) + '\n');

const server = createServer((req, res) => {
  if (req.url === '/health') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, pid: process.pid, startedAt }));
    return;
  }
  res.writeHead(200, { 'content-type': 'text/plain' });
  res.end('botmux demo addon service\n');
});

server.listen(port, '0.0.0.0');

function shutdown() {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1000).unref();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
