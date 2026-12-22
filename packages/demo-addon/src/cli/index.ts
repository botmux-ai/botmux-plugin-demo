import type { PluginCliContext } from '../../../../shared/plugin-api';

export default {
  'addon:ping'(ctx: PluginCliContext): string {
    return JSON.stringify({
      pluginId: ctx.pluginId,
      args: ctx.args,
      settingsPath: ctx.api.settingsPath,
    });
  },

  'addon:resolve'(ctx: PluginCliContext): string {
    return ctx.api.resolve('./dashboard/index.js');
  },
};
