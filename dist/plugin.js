const surfaceModules = {
  cli: () => import('./surfaces/cli.js'),
  worker: () => import('./surfaces/worker.js'),
  dashboard: () => import('./surfaces/dashboard.js'),
};

export default {
  async apply(api, ctx) {
    const loader = surfaceModules[ctx.runtime];
    if (!loader) return undefined;
    const mod = await loader();
    return mod.default?.(api, ctx);
  },
};
