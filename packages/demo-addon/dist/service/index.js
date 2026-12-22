// packages/demo-addon/src/service/index.ts
var port = Number(process.env.BOTMUX_DEMO_ADDON_SERVICE_PORT ?? 9356);
var service_default = {
  mode: "auto",
  port,
  pm2: {
    script: "./service/server.js",
    args: ["--port", String(port)],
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
