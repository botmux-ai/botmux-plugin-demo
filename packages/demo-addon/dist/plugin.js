const surfaceModules = {
  cli: () => import('./surfaces/cli.js'),
  worker: () => import('./surfaces/worker.js'),
  dashboard: () => import('./surfaces/dashboard.js'),
};

export default async function apply(api, ctx) {
  const loader = surfaceModules[ctx.runtime];
  if (!loader) return undefined;
  try {
    const mod = await loader();
    return mod.default?.(api, ctx);
  } catch (error) {
    if (error?.code === 'ERR_MODULE_NOT_FOUND') return undefined;
    api.logger?.error?.(`demo-addon ${ctx.runtime} surface failed`, error);
    throw error;
  }
}
