const port = Number(process.env.BOTMUX_DEMO_ADDON_SERVICE_PORT ?? 9356);

export default {
  mode: 'auto',
  port,
  pm2: {
    script: './service/server.js',
    args: ['--port', String(port)],
    env: {
      PORT: String(port),
    },
    autorestart: true,
  },
  urls({ host }: { host: string }) {
    return {
      openUrl: `http://${host}:${port}/`,
      healthUrl: `http://${host}:${port}/health`,
    };
  },
};
