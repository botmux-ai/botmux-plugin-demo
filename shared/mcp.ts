import { createInterface } from 'node:readline';

export interface McpRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: {
    protocolVersion?: string;
    name?: string;
    arguments?: unknown;
    [key: string]: unknown;
  };
}

export interface McpTool {
  name: string;
  description: string;
  inputSchema: { type: 'object' };
}

interface StdioMcpOptions {
  serverName: string;
  tools: McpTool[];
  toolCallText: (request: McpRequest) => string;
}

/** A dependency-free newline-delimited JSON-RPC MCP server for the fixtures. */
export function startStdioMcpServer(options: StdioMcpOptions): void {
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
  const send = (message: unknown): void => {
    process.stdout.write(`${JSON.stringify(message)}\n`);
  };

  input.on('line', (line) => {
    if (!line.trim()) return;
    let request: McpRequest;
    try {
      request = JSON.parse(line) as McpRequest;
    } catch {
      send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
      return;
    }
    if (request.id === undefined) return;

    if (request.method === 'initialize') {
      send({
        jsonrpc: '2.0',
        id: request.id,
        result: {
          protocolVersion: request.params?.protocolVersion ?? '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: { name: options.serverName, version: '0.1.0' },
        },
      });
      return;
    }
    if (request.method === 'tools/list') {
      send({ jsonrpc: '2.0', id: request.id, result: { tools: options.tools } });
      return;
    }
    if (request.method === 'tools/call') {
      const requestedName = request.params?.name;
      if (typeof requestedName !== 'string' || !options.tools.some(tool => tool.name === requestedName)) {
        send({
          jsonrpc: '2.0',
          id: request.id,
          error: { code: -32602, message: `Unknown or unadvertised tool: ${String(requestedName)}` },
        });
        return;
      }
      send({
        jsonrpc: '2.0',
        id: request.id,
        result: {
          content: [{ type: 'text', text: options.toolCallText(request) }],
        },
      });
      return;
    }
    if (request.method === 'ping') {
      send({ jsonrpc: '2.0', id: request.id, result: {} });
      return;
    }
    send({ jsonrpc: '2.0', id: request.id, error: { code: -32601, message: 'Method not found' } });
  });
}

export function echoTool(description = 'Shared collision fixture'): McpTool {
  return { name: 'echo', description, inputSchema: { type: 'object' } };
}

export function uniqueTool(routeName: string, description: string): McpTool {
  return { name: `${routeName}_unique`, description, inputSchema: { type: 'object' } };
}
