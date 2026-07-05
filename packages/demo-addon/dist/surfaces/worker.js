export default function registerAddonWorker(api) {
  return api.worker.configureMcp.tap('demo-addon-worker', (ctx) => {
    ctx.addMcpServer('addon-dynamic', {
      command: ['node', './dist/mcp-server.js', '--dynamic', ctx.botId, ctx.sessionId],
      env: {
        ADDON_DYNAMIC_BOT: ctx.botId,
        ADDON_DYNAMIC_SESSION: ctx.sessionId,
      },
    });
  });
}
