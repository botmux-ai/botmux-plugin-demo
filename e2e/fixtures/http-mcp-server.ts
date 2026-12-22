import { createServer } from 'node:http';
import type { ServerResponse } from 'node:http';

interface HttpMcpRequest {
  id?: string | number | null;
  method?: string;
  params?: {
    protocolVersion?: string;
    name?: string;
    arguments?: unknown;
  };
}

const port = Number(process.argv[2]);
if (!Number.isInteger(port) || port <= 0) throw new Error('A valid port is required');

function send(res: ServerResponse, status: number, body?: unknown): void {
  res.writeHead(status, body === undefined ? {} : { 'content-type': 'application/json' });
  res.end(body === undefined ? undefined : JSON.stringify(body));
}

const server = createServer(async (req, res) => {
  if (req.method !== 'POST' || req.url !== '/mcp') {
    send(res, 405, {
      jsonrpc: '2.0',
      id: null,
      error: { code: -32000, message: 'Method not allowed' },
    });
    return;
  }

  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const message = JSON.parse(Buffer.concat(chunks).toString('utf8')) as HttpMcpRequest;
  if (message.id === undefined) {
    send(res, 202);
    return;
  }

  let result;
  if (message.method === 'initialize') {
    result = {
      protocolVersion: message.params?.protocolVersion ?? '2025-11-25',
      capabilities: { tools: {} },
      serverInfo: { name: 'demo-http', version: '1.0.0' },
    };
  } else if (message.method === 'tools/list') {
    result = {
      tools: [
        { name: 'echo', description: 'HTTP echo', inputSchema: { type: 'object' } },
        { name: 'demo-http_unique', description: 'HTTP unique', inputSchema: { type: 'object' } },
      ],
    };
  } else if (message.method === 'tools/call') {
    result = {
      content: [{ type: 'text', text: `demo-http:${message.params?.name}:${JSON.stringify(message.params?.arguments ?? {})}` }],
    };
  } else {
    send(res, 200, {
      jsonrpc: '2.0',
      id: message.id,
      error: { code: -32601, message: `Method not found: ${message.method}` },
    });
    return;
  }

  send(res, 200, { jsonrpc: '2.0', id: message.id, result });
});

server.listen(port, '127.0.0.1', () => process.stdout.write('READY\n'));
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => server.close(() => process.exit(0)));
}
