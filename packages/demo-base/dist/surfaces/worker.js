export default function registerBaseWorker(api) {
  return api.worker.configureMcp.tap('demo-base-worker', (ctx) => {
    ctx.addMcpServer('base-dynamic', {
      command: ['node', './dist/mcp-server.js', '--dynamic', ctx.sessionId],
      env: {
        BASE_DYNAMIC_BOT: ctx.botId,
        BASE_DYNAMIC_PLUGIN_COUNT: String(ctx.pluginIds.length),
      },
    });
  });
}
