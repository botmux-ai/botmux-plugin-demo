import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SERVICE_PORT = Number(process.env.BOTMUX_DEMO_LIFECYCLE_SERVICE_PORT ?? 9358);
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
      const child = spawn(process.execPath, [SERVICE_PATH], {
        cwd: PLUGIN_ROOT,
        detached: true,
        env: { ...process.env, PORT: String(SERVICE_PORT) },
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

export default function apply() {
  return undefined;
}
