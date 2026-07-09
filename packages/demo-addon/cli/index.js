export default {
  'addon:ping'(ctx) {
    return JSON.stringify({
      pluginId: ctx.pluginId,
      args: ctx.args,
      settingsPath: ctx.api.settingsPath,
    });
  },

  'addon:resolve'(ctx) {
    return ctx.api.resolve('./dashboard/index.js');
  },
};
