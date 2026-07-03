export default function registerCli(api) {
  const unregisterPing = api.cli.registerCommand({
    name: 'demo:ping',
    description: 'Print a demo plugin pong and remember the last argument.',
    run({ args }) {
      const name = args[0] || 'botmux';
      api.config.set('lastPing', name);
      return `demo:pong ${name}`;
    },
  });

  const unregisterConfig = api.cli.registerCommand({
    name: 'demo:config',
    description: 'Print the demo plugin private config JSON.',
    run() {
      return JSON.stringify(api.config.get() ?? {}, null, 2);
    },
  });

  return () => {
    unregisterConfig();
    unregisterPing();
  };
}
