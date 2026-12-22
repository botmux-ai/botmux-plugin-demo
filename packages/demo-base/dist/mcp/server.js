// shared/mcp.ts
import { createInterface } from "node:readline";
function startStdioMcpServer(options) {
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
  const send = (message) => {
    process.stdout.write(`${JSON.stringify(message)}
`);
  };
  input.on("line", (line) => {
    if (!line.trim())
      return;
    let request;
    try {
      request = JSON.parse(line);
    } catch {
      send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
      return;
    }
    if (request.id === undefined)
      return;
    if (request.method === "initialize") {
      send({
        jsonrpc: "2.0",
        id: request.id,
        result: {
          protocolVersion: request.params?.protocolVersion ?? "2024-11-05",
          capabilities: { tools: {} },
          serverInfo: { name: options.serverName, version: "0.1.0" }
        }
      });
      return;
    }
    if (request.method === "tools/list") {
      send({ jsonrpc: "2.0", id: request.id, result: { tools: options.tools } });
      return;
    }
    if (request.method === "tools/call") {
      const requestedName = request.params?.name;
      if (typeof requestedName !== "string" || !options.tools.some((tool) => tool.name === requestedName)) {
        send({
          jsonrpc: "2.0",
          id: request.id,
          error: { code: -32602, message: `Unknown or unadvertised tool: ${String(requestedName)}` }
        });
        return;
      }
      send({
        jsonrpc: "2.0",
        id: request.id,
        result: {
          content: [{ type: "text", text: options.toolCallText(request) }]
        }
      });
      return;
    }
    if (request.method === "ping") {
      send({ jsonrpc: "2.0", id: request.id, result: {} });
      return;
    }
    send({ jsonrpc: "2.0", id: request.id, error: { code: -32601, message: "Method not found" } });
  });
}
function echoTool(description = "Shared collision fixture") {
  return { name: "echo", description, inputSchema: { type: "object" } };
}
function uniqueTool(routeName, description) {
  return { name: `${routeName}_unique`, description, inputSchema: { type: "object" } };
}

// packages/demo-base/src/mcp/server.ts
var routeName = "demo-base";
startStdioMcpServer({
  serverName: process.env.DEMO_MCP_PLUGIN || "demo-base",
  tools: [echoTool(), uniqueTool(routeName, "Unique base tool")],
  toolCallText: (request) => `${routeName}:${request.params?.name}:revision=${process.env.DEMO_MCP_REVISION || "unset"}`
});
