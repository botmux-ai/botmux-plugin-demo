export default function registerBaseCli(api) {
  const unregister = [];

  unregister.push(api.cli.registerCommand({
    name: 'base:set-config',
    description: 'Set demo-base config values used by static MCP templates.',
    run(ctx) {
      const token = ctx.args[0] ?? 'base-token';
      const nested = ctx.args[1] ?? 'nested-token';
      api.config.set('token', token);
      api.config.set('nested.value', nested);
      return `demo-base config token=${token} nested=${nested}`;
    },
  }));

  unregister.push(api.cli.registerCommand({
    name: 'base:show-config',
    description: 'Print demo-base config values.',
    run() {
      return JSON.stringify({
        token: api.config.get('token') ?? null,
        nested: api.config.get('nested.value') ?? null,
      });
    },
  }));

  return () => {
    for (const dispose of unregister.reverse()) dispose();
  };
}
