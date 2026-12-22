#!/usr/bin/env node
import { echoTool, startStdioMcpServer, uniqueTool } from '../../../../shared/mcp';

const routeName = 'demo-addon';
startStdioMcpServer({
  serverName: process.env.DEMO_MCP_PLUGIN || 'demo-addon',
  tools: [echoTool(), uniqueTool(routeName, 'Unique addon tool')],
  toolCallText: request => `${routeName}:${request.params?.name}`,
});
