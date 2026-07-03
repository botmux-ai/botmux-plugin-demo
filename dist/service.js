import { createServer } from 'node:http';

if (process.argv.includes('--check')) {
  console.log('demo service check ok');
  process.exit(0);
}

const port = Number(process.env.PORT || 9355);
const startedAt = new Date().toISOString();

const server = createServer((req, res) => {
  if (req.url === '/health') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, service: 'botmux-plugin-demo', startedAt }));
    return;
  }
  res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
  res.end(`botmux plugin demo service running since ${startedAt}\n`);
});

server.listen(port, '127.0.0.1', () => {
  console.log(`botmux plugin demo service listening on 127.0.0.1:${port}`);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
  });
}
