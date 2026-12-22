import { afterAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const tempDirectories: string[] = [];
const environmentRoot = mkdtempSync(join(tmpdir(), 'botmux-demo-runtime-env-'));
tempDirectories.push(environmentRoot);
afterAll(() => {
  for (const directory of tempDirectories) rmSync(directory, { recursive: true, force: true });
});

function cleanEnvironment(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
    HOME: environmentRoot,
    TMPDIR: environmentRoot,
    NO_COLOR: '1',
    ...(process.env.SYSTEMROOT ? { SYSTEMROOT: process.env.SYSTEMROOT } : {}),
    ...extra,
  };
}

interface McpResponse {
  id?: number;
  result?: {
    serverInfo?: { name?: string };
    tools?: Array<{ name: string }>;
    content?: Array<{ text?: string }>;
  };
  error?: { code?: number; message?: string };
}

function runMcp(
  command: string,
  args: string[],
  extraEnv: NodeJS.ProcessEnv = {},
  toolName = 'echo',
): McpResponse[] {
  const requests = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } },
    { jsonrpc: '2.0', method: 'notifications/initialized', params: {} },
    { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: toolName, arguments: {} } },
  ];
  const result = spawnSync(command, args, {
    input: `${requests.map(request => JSON.stringify(request)).join('\n')}\n`,
    encoding: 'utf8',
    env: cleanEnvironment(extraEnv),
    timeout: 10_000,
  });
  expect(result.status, result.stderr).toBe(0);
  return String(result.stdout).split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line) as McpResponse);
}

describe('built plugin runtime', () => {
  test('CLI, Dashboard, and service entries remain native Node ESM', () => {
    const moduleUrl = (path: string): string => JSON.stringify(pathToFileURL(join(repoRoot, path)).href);
    const source = `
      const base = (await import(${moduleUrl('packages/demo-base/dist/cli/index.js')})).default;
      const values = new Map();
      const baseContext = { args: ['token-a', 'nested-a'], api: { config: { set: (key, value) => values.set(key, value), get: key => values.get(key) } } };
      const setResult = base['base:set-config'](baseContext);
      const showResult = base['base:show-config'](baseContext);
      if (!setResult.includes('token-a') || !showResult.includes('nested-a')) throw new Error('base CLI failed');

      const addon = (await import(${moduleUrl('packages/demo-addon/dist/cli/index.js')})).default;
      const addonResult = JSON.parse(addon['addon:ping']({ pluginId: 'demo-addon', args: ['hello'], api: { settingsPath: '/tmp/settings.json' } }));
      if (addonResult.pluginId !== 'demo-addon' || addonResult.args[0] !== 'hello') throw new Error('addon CLI failed');
      const dashboard = (await import(${moduleUrl('packages/demo-addon/dist/dashboard/index.js')})).default;
      if (dashboard({ pluginId: 'demo-addon' }) !== 'Demo dashboard loaded for demo-addon') throw new Error('dashboard failed');

      const addonService = (await import(${moduleUrl('packages/demo-addon/dist/service/index.js')})).default;
      const lifecycleService = (await import(${moduleUrl('packages/demo-lifecycle/dist/service/index.js')})).default;
      if (addonService.mode !== 'auto' || addonService.urls({ host: '127.0.0.1' }).healthUrl !== 'http://127.0.0.1:9356/health') throw new Error('auto service failed');
      if (lifecycleService.mode !== 'manual' || lifecycleService.pm2.script !== './service/server.js') throw new Error('manual service failed');
      console.log('node-esm-ok');
    `;
    const result = spawnSync('node', ['--input-type=module', '--eval', source], {
      encoding: 'utf8', timeout: 10_000, env: cleanEnvironment(),
    });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout.trim()).toBe('node-esm-ok');
  });

  test('Node stdio MCP and directly executable MCP preserve their protocol', () => {
    const base = runMcp('node', [join(repoRoot, 'packages/demo-base/dist/mcp/server.js')], { DEMO_MCP_REVISION: '2' });
    expect(base.find(response => response.id === 1)?.result?.serverInfo?.name).toBe('demo-base');
    expect(base.find(response => response.id === 2)?.result?.tools?.map(tool => tool.name)).toEqual(['echo', 'demo-base_unique']);
    expect(base.find(response => response.id === 3)?.result?.content?.[0]?.text).toBe('demo-base:echo:revision=2');

    const addon = runMcp(join(repoRoot, 'packages/demo-addon/dist/mcp/server.js'), ['--direct']);
    expect(addon.find(response => response.id === 1)?.result?.serverInfo?.name).toBe('demo-addon');
    expect(addon.find(response => response.id === 2)?.result?.tools?.map(tool => tool.name)).toEqual(['echo', 'demo-addon_unique']);
    expect(addon.find(response => response.id === 3)?.result?.content?.[0]?.text).toBe('demo-addon:echo');
  });

  test('tools/call rejects unadvertised names, including an empty advertised catalog', () => {
    const unknown = runMcp(
      'node',
      [join(repoRoot, 'packages/demo-base/dist/mcp/server.js')],
      {},
      'not-advertised',
    );
    expect(unknown.find(response => response.id === 3)?.error?.code).toBe(-32602);
    expect(unknown.find(response => response.id === 3)?.result).toBeUndefined();

    const empty = runMcp(process.execPath, [join(repoRoot, 'test', 'empty-mcp-fixture.ts')]);
    expect(empty.find(response => response.id === 2)?.result?.tools).toEqual([]);
    expect(empty.find(response => response.id === 3)?.error?.code).toBe(-32602);
    expect(empty.find(response => response.id === 3)?.result).toBeUndefined();
  });

  test('packed postinstall keeps its .mjs filename and marker behavior', () => {
    const tempDirectory = mkdtempSync(join(tmpdir(), 'botmux-demo-packed-test-'));
    tempDirectories.push(tempDirectory);
    cpSync(join(repoRoot, 'packages/demo-packed/dist'), tempDirectory, { recursive: true });
    const result = spawnSync('node', [join(tempDirectory, 'postinstall.mjs')], {
      encoding: 'utf8', timeout: 10_000, env: cleanEnvironment(),
    });
    expect(result.status, result.stderr).toBe(0);
    const marker = join(tempDirectory, 'postinstall-ran.txt');
    expect(existsSync(marker)).toBe(true);
    expect(readFileSync(marker, 'utf8')).toBe('postinstall ran\n');
  });
});
