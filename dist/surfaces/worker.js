export default function registerWorker(api) {
  return api.worker.configureMcp.tap('demo-dynamic-mcp', (ctx) => {
    ctx.addMcpServer('demo-dynamic', {
      command: ['node', './dist/mcp-server.js', '--dynamic', ctx.sessionId],
      env: {
        DEMO_BOT: ctx.botId,
        DEMO_PLUGIN_COUNT: String(ctx.pluginIds.length),
      },
    });
  });
}
