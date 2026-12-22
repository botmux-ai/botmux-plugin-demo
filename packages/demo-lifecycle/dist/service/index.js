// packages/demo-lifecycle/src/service/index.ts
var port = Number(process.env.BOTMUX_DEMO_LIFECYCLE_SERVICE_PORT ?? 9358);
var service_default = {
  mode: "manual",
  port,
  pm2: {
    script: "./service/server.js",
    env: {
      PORT: String(port)
    },
    autorestart: true
  },
  urls({ host }) {
    return {
      openUrl: `http://${host}:${port}/`,
      healthUrl: `http://${host}:${port}/health`
    };
  }
};
export {
  service_default as default
};
