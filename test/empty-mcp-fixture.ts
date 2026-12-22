import { startStdioMcpServer } from '../shared/mcp.ts';

startStdioMcpServer({
  serverName: 'empty-tools',
  tools: [],
  toolCallText: () => { throw new Error('an empty tool advertisement must never dispatch'); },
});
