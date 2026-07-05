export default function registerAddonCli(api) {
  const unregister = [];

  unregister.push(api.cli.registerCommand({
    name: 'addon:ping',
    description: 'Return a structured response from the demo-addon CLI surface.',
    run(ctx) {
      return JSON.stringify({
        pluginId: ctx.pluginId,
        args: ctx.args,
        settingsPath: api.settingsPath,
      });
    },
  }));

  unregister.push(api.cli.registerCommand({
    name: 'addon:resolve',
    description: 'Resolve a path through the plugin API.',
    run() {
      return api.resolve('./dashboard/index.html');
    },
  }));

  return () => {
    for (const dispose of unregister.reverse()) dispose();
  };
}
