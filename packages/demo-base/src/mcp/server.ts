import { echoTool, startStdioMcpServer, uniqueTool } from '../../../../shared/mcp';

const routeName = 'demo-base';
startStdioMcpServer({
  serverName: process.env.DEMO_MCP_PLUGIN || 'demo-base',
  tools: [echoTool(), uniqueTool(routeName, 'Unique base tool')],
  toolCallText: request => `${routeName}:${request.params?.name}:revision=${process.env.DEMO_MCP_REVISION || 'unset'}`,
});
