export default {
  'base:set-config'(ctx) {
    const token = ctx.args[0] ?? 'base-token';
    const nested = ctx.args[1] ?? 'nested-token';
    ctx.api.config.set('token', token);
    ctx.api.config.set('nested.value', nested);
    return `demo-base config token=${token} nested=${nested}`;
  },

  'base:show-config'(ctx) {
    return JSON.stringify({
      token: ctx.api.config.get('token') ?? null,
      nested: ctx.api.config.get('nested.value') ?? null,
    });
  },
};
