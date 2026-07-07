import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const surfaceModules = {
  cli: () => import('./surfaces/cli.js'),
  worker: () => import('./surfaces/worker.js'),
  dashboard: () => import('./surfaces/dashboard.js'),
};

const SERVICE_PORT = Number(process.env.BOTMUX_DEMO_ADDON_SERVICE_PORT ?? 9356);
const SERVICE_PATH = fileURLToPath(new URL('./service.js', import.meta.url));
const PLUGIN_ROOT = fileURLToPath(new URL('../', import.meta.url));

function serviceUrls(port = SERVICE_PORT) {
  return {
    port,
    openUrl: `http://127.0.0.1:${port}/`,
    healthUrl: `http://127.0.0.1:${port}/health`,
  };
}

async function readServiceHealth(port = SERVICE_PORT) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(1000) });
    if (!response.ok) return undefined;
    return await response.json();
  } catch {
    return undefined;
  }
}

export async function applyService(api) {
  return {
    async status() {
      const health = await readServiceHealth();
      return health?.ok
        ? { status: 'online', pid: health.pid, ...serviceUrls() }
        : { status: 'stopped', ...serviceUrls() };
    },

    async start() {
      const current = await this.status();
      if (current.status === 'online') return current;
      const child = spawn(process.execPath, [SERVICE_PATH, '--port', String(SERVICE_PORT)], {
        cwd: PLUGIN_ROOT,
        detached: true,
        stdio: 'ignore',
      });
      child.unref();
      return { status: 'online', pid: child.pid, ...serviceUrls() };
    },

    async stop(_ctx, state) {
      const pid = typeof state?.pid === 'number' ? state.pid : (await readServiceHealth())?.pid;
      if (pid) {
        try { process.kill(pid, 'SIGTERM'); } catch { /* already stopped */ }
      }
      return { status: 'stopped', ...serviceUrls() };
    },
  };
}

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
