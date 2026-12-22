const port = Number(process.env.BOTMUX_DEMO_LIFECYCLE_SERVICE_PORT ?? 9358);

export default {
  mode: 'manual',
  port,
  pm2: {
    script: './service/server.js',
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
