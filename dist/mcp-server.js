process.stdin.resume();

const mode = process.argv.includes('--dynamic') ? 'dynamic' : 'static';
const payload = {
  jsonrpc: '2.0',
  method: 'notifications/initialized',
  params: {
    name: `botmux-plugin-demo-${mode}`,
    session: process.env.DEMO_SESSION || process.argv.at(-1) || '',
    bot: process.env.DEMO_BOT || '',
  },
};

process.stdout.write(JSON.stringify(payload) + '\n');
