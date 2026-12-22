// packages/demo-addon/src/cli/index.ts
var cli_default = {
  "addon:ping"(ctx) {
    return JSON.stringify({
      pluginId: ctx.pluginId,
      args: ctx.args,
      settingsPath: ctx.api.settingsPath
    });
  },
  "addon:resolve"(ctx) {
    return ctx.api.resolve("./dashboard/index.js");
  }
};
export {
  cli_default as default
};
