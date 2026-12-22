import { startStdioMcpServer } from '../../../../shared/mcp';

startStdioMcpServer({
  serverName: 'demo-conflict',
  tools: [],
  toolCallText: () => 'demo-conflict',
});
