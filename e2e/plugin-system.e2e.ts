import { spawn, spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  createOwnedE2eHome,
  ownedE2eHomeFromEnv,
  removeOwnedE2eHome,
} from './home-ownership.ts';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const typeScriptRuntimeArgs = process.versions.bun ? [] : ['--experimental-strip-types'];

interface RunOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  timeout?: number;
  expectFailure?: boolean;
}

interface McpResponse {
  id?: string | number | null;
  result?: {
    serverInfo?: { name?: string; version?: string };
    tools?: Array<{ name: string; description?: string; inputSchema?: unknown }>;
    content?: Array<{ type?: string; text?: string }>;
  };
  error?: unknown;
}

interface PluginSkill {
  name: string;
  source: { type: string; pluginId?: string };
}

interface ServiceReport {
  status: string;
  openUrl?: string;
  healthUrl?: string;
}

interface DashboardPlugin {
  id: string;
  dependencies?: string[];
  pinnedToSidebar?: boolean;
  serviceReport?: ServiceReport;
  enabledGlobal?: boolean;
  enabledByBot?: Record<string, boolean>;
}

interface PluginManagement {
  plugins?: DashboardPlugin[];
  bots?: Array<{ id: string }>;
}

interface DashboardPayload {
  plugins?: Array<{ pluginId: string; id: string; pinned?: boolean }>;
}

interface MaterializedContributions {
  mcp?: Array<{ name: string }>;
  cli?: Array<{ name: string }>;
  skills?: Array<{ name: string }>;
  dashboard?: Array<{ id: string }>;
  service?: Array<{ name: string }>;
}

function argValue(name: string, fallback: string): string {
  const idx = process.argv.indexOf(name);
  return idx >= 0 ? process.argv[idx + 1] : fallback;
}

const botmuxRepo = resolve(argValue('--botmux-repo', process.env.BOTMUX_REPO ?? join(repoRoot, '..', 'botmux')));
const botmuxCli = join(botmuxRepo, 'dist', 'cli.js');
if (!existsSync(botmuxCli)) {
  throw new Error(`botmux dist CLI not found: ${botmuxCli}. Run "bun run build" in the botmux repo first.`);
}
// Builtins-only Core helpers: combine CLI-child redaction with the same exact
// path/session scrub used by Core's test fences before registry/config loads.
const { redactChildEnv, scrubSessionTurnMarkerEnv } = await import(pathToFileURL(join(botmuxRepo, 'dist', 'utils', 'child-env.js')).href);

function isolatedProcessEnv(home: string): NodeJS.ProcessEnv {
  const clean = redactChildEnv(process.env);
  scrubSessionTurnMarkerEnv(clean);
  for (const name of [
    'BOTS_CONFIG', 'PM2_HOME', 'PLUGIN_PM2_HOME', 'BOTMUX_USAGE_DIR',
    'BOTMUX_DASHBOARD_CONTROL_AUDIT_PATH', 'BOTMUX_CORE_STATE_DIR',
    'BOTMUX_GLOBAL_CONFIG_FILE', 'BOTMUX_WRAPPER_BIN', 'BOTMUX_BIN',
    'BOTMUX_DATA_DIR', 'MIRAMCP_CONFIG_PATH', 'MIRA_CONFIG_PATH',
    'MIRAMCP_PID_FILE', 'BOTMUX_MCP_GATEWAY_SOCKET',
    'BOTMUX_MCP_GATEWAY_REQUIRED', 'BOTMUX_MCP_GATEWAY_INSTALL_ENTRY',
    'SESSION_DATA_DIR', 'DBUS_SESSION_BUS_ADDRESS',
    'BOTMUX_DEMO_E2E_HOME', 'BOTMUX_DEMO_E2E_TOKEN',
  ]) delete clean[name];
  for (const [name, relative] of [
    ['CODEX_HOME', '.codex'], ['CLAUDE_CONFIG_DIR', '.claude'],
    ['GROK_HOME', '.grok'], ['TRAE_HOME', '.trae'], ['HERMES_HOME', '.hermes'],
    ['RELAY_CONFIG_DIR', '.relay'], ['XDG_CONFIG_HOME', '.config'],
    ['XDG_CACHE_HOME', '.cache'],
  ] as const) {
    if (clean[name]) clean[name] = join(home, relative);
  }
  clean.BOTMUX_FENCED_RUN = '1';
  clean.BOTMUX_NO_CLAIM = '1';
  return clean;
}

// Bun snapshots os.homedir() at process startup. Both runtimes re-exec so the
// owned HOME is present before Core config/registry modules load. Inherited
// values are trusted only when HOME, the random token and marker all match.
let ownedHome = ownedE2eHomeFromEnv(process.env);
if (!ownedHome) {
  const parentHome = createOwnedE2eHome();
  let childStatus = 1;
  let failure: unknown;
  try {
    let ipcBasePort = await findFreePort();
    while (ipcBasePort + 256 > 65_535) ipcBasePort = await findFreePort();
    const child = spawnSync(process.execPath, [
      ...typeScriptRuntimeArgs,
      fileURLToPath(import.meta.url),
      ...process.argv.slice(2),
    ], {
      cwd: process.cwd(),
      env: {
        ...isolatedProcessEnv(parentHome.path),
        HOME: parentHome.path,
        BOTMUX_DEMO_E2E_HOME: parentHome.path,
        BOTMUX_DEMO_E2E_TOKEN: parentHome.token,
        BOTMUX_DAEMON_IPC_BASE_PORT: String(ipcBasePort),
      },
      stdio: 'inherit',
    });
    if (child.error) throw child.error;
    if (child.status === null) throw new Error(`plugin E2E child terminated by signal ${child.signal ?? 'unknown'}`);
    childStatus = child.status;
  } catch (error) {
    failure = error;
  }
  // Every non-zero, signal and spawn failure cleans the parent-owned tree.
  // KEEP_HOME can preserve only a successful, ownership-verified run.
  const keep = failure === undefined && childStatus === 0 && process.env.BOTMUX_DEMO_KEEP_HOME === '1';
  if (!keep) removeOwnedE2eHome(parentHome);
  if (failure !== undefined) throw failure;
  process.exit(childStatus);
}
const tempHome = ownedHome.path;

async function findFreePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => resolvePort(port));
    });
  });
}

const botmuxHome = join(tempHome, '.botmux');
const demoBaseSource = join(tempHome, 'fixtures', 'demo-base');
const dashboardPort = String(await findFreePort());
const manualServicePort = await findFreePort();
const lifecycleServicePort = await findFreePort();
const httpMcpPort = await findFreePort();
const baseEnv = isolatedProcessEnv(tempHome);
delete baseEnv.BOTMUX_DEMO_E2E_HOME;
delete baseEnv.BOTMUX_DEMO_E2E_TOKEN;
const env = {
  ...baseEnv,
  HOME: tempHome,
  BOTMUX_NO_CLAIM: '1',
  BOTMUX_REQUIRE_MENTION_DECISION: 'false',
  BOTMUX_DASHBOARD_HOST: '127.0.0.1',
  BOTMUX_DASHBOARD_PORT: dashboardPort,
  SESSION_DATA_DIR: join(botmuxHome, 'data'),
  BOTMUX_DEMO_ADDON_SERVICE_PORT: String(manualServicePort),
  BOTMUX_DEMO_LIFECYCLE_SERVICE_PORT: String(lifecycleServicePort),
};
process.env.HOME = tempHome;
process.env.BOTMUX_DASHBOARD_HOST = env.BOTMUX_DASHBOARD_HOST;
process.env.BOTMUX_DASHBOARD_PORT = env.BOTMUX_DASHBOARD_PORT;
process.env.SESSION_DATA_DIR = env.SESSION_DATA_DIR;

const { config: botmuxConfig } = await import(pathToFileURL(join(botmuxRepo, 'dist', 'config.js')).href);
const { resolvePluginSkillPackages } = await import(pathToFileURL(join(botmuxRepo, 'dist', 'core', 'plugins', 'skills.js')).href);
const { prepareSessionSkillPrompt } = await import(pathToFileURL(join(botmuxRepo, 'dist', 'core', 'skills', 'session-runtime.js')).href);
const { prepareCliPluginGeneration } = await import(pathToFileURL(join(botmuxRepo, 'dist', 'core', 'plugins', 'cli-generation.js')).href);
const { ensureSessionPluginManifest } = await import(pathToFileURL(join(botmuxRepo, 'dist', 'core', 'plugins', 'session-manifest.js')).href);
const { ensureGatewayEntry } = await import(pathToFileURL(join(botmuxRepo, 'dist', 'core', 'plugins', 'mcp', 'gateway-installer.js')).href);
const { startSessionMcpGatewayHost } = await import(pathToFileURL(join(botmuxRepo, 'dist', 'core', 'plugins', 'mcp', 'host.js')).href);
const serviceHost = botmuxConfig.dashboard.externalHost;
const serviceOpenUrl = (port: number): string => `http://${serviceHost}:${port}/`;
const serviceHealthUrl = (port: number): string => `http://${serviceHost}:${port}/health`;
const localServiceHealthUrl = (port: number): string => `http://127.0.0.1:${port}/health`;

const createdTarballs: string[] = [];
const steps: string[] = [];
let mainSucceeded = false;
let httpMcpChild: ReturnType<typeof spawn> | undefined;

function log(step: string): void {
  steps.push(step);
  console.log(`✓ ${step}`);
}

function fail(message: string): never {
  throw new Error(message);
}

function readJson(path: string): any {
  return JSON.parse(readFileSync(path, 'utf-8'));
}

function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(value, null, 2) + '\n');
}

function run(command: string, args: string[], options: RunOptions = {}): string {
  const result = spawnSync(command, args, {
    cwd: options.cwd ?? repoRoot,
    env: options.env ?? env,
    encoding: 'utf-8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: options.timeout ?? 120_000,
  });
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
  if (options.expectFailure) {
    if (result.status === 0) fail(`expected failure: ${command} ${args.join(' ')}\n${output}`);
  } else if (result.status !== 0) {
    fail(`command failed (${result.status}): ${command} ${args.join(' ')}\n${output}`);
  }
  return output.trim();
}

function botmux(args: string[], options: RunOptions = {}): string {
  return run(process.execPath, [botmuxCli, ...args], options);
}

function assertIncludes(text: string, needle: string, label: string): void {
  if (!text.includes(needle)) fail(`${label} missing ${JSON.stringify(needle)}\n${text}`);
}

function assertJsonPath(value: any, path: string, expected: unknown, label: string): void {
  let current = value;
  for (const part of path.split('.')) current = current?.[part];
  if (current !== expected) fail(`${label}: expected ${path}=${JSON.stringify(expected)}, got ${JSON.stringify(current)}`);
}

function assertMcpHandshake(command: string, args: string[], label: string, expectedServerName: string): void {
  const requests = [
    {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'botmux-plugin-e2e', version: '1' },
      },
    },
    { jsonrpc: '2.0', method: 'notifications/initialized', params: {} },
    { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
  ];
  const result = spawnSync(command, args, {
    cwd: repoRoot,
    env,
    input: `${requests.map(request => JSON.stringify(request)).join('\n')}\n`,
    encoding: 'utf-8',
    stdio: ['pipe', 'pipe', 'pipe'],
    timeout: 10_000,
  });
  if (result.status !== 0) {
    fail(`${label} process failed (${result.status}): ${result.stderr ?? ''}`);
  }
  const responses = String(result.stdout ?? '')
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      try {
        return JSON.parse(line) as McpResponse;
      } catch {
        fail(`${label} returned invalid JSON-RPC: ${line}`);
      }
    });
  const initialize = responses.find(response => response?.id === 1);
  const tools = responses.find(response => response?.id === 2);
  if (initialize?.result?.serverInfo?.name !== expectedServerName) {
    fail(`${label} initialize response missing expected serverInfo: ${JSON.stringify(initialize)}`);
  }
  if (!Array.isArray(tools?.result?.tools)) {
    fail(`${label} tools/list response is invalid: ${JSON.stringify(tools)}`);
  }
}

async function queryGateway(sessionId: string, calls: string[] = []): Promise<McpResponse[]> {
  const requests = [
    {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-11-25',
        capabilities: {},
        clientInfo: { name: 'botmux-plugin-gateway-e2e', version: '1' },
      },
    },
    { jsonrpc: '2.0', method: 'notifications/initialized', params: {} },
    { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
    ...calls.map((name, index) => ({
      jsonrpc: '2.0',
      id: 3 + index,
      method: 'tools/call',
      params: { name, arguments: { from: 'e2e' } },
    })),
  ];
  // Current Core deliberately keeps descriptor reads in the trusted worker-side
  // host. `mcp serve` is only its authenticated stdio relay for managed sessions.
  const host = await startSessionMcpGatewayHost({ sessionId, dataDir: env.SESSION_DATA_DIR });
  try {
    const child = spawn(process.execPath, [botmuxCli, 'mcp', 'serve'], {
      cwd: repoRoot,
      env: {
        ...env,
        BOTMUX_SESSION_ID: sessionId,
        BOTMUX_MCP_GATEWAY_SOCKET: host.socketPath,
        BOTMUX_MCP_GATEWAY_REQUIRED: '1',
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stderr = '';
    let stdoutTail = '';
    const responses: McpResponse[] = [];
    const expectedIds = new Set([1, 2, ...calls.map((_, index) => 3 + index)]);
    const receivedIds = new Set<number>();
    let inputEnded = false;
    let rejectCompleted: (error: Error) => void = () => undefined;
    child.stderr.on('data', chunk => { stderr += String(chunk); });
    const completed = new Promise<void>((resolveCompleted, reject) => {
      rejectCompleted = reject;
      const timeout = setTimeout(() => {
        child.kill('SIGKILL');
        reject(new Error(`Botmux MCP Gateway timed out: ${stderr}`));
      }, 15_000);
      child.once('error', error => {
        clearTimeout(timeout);
        reject(error);
      });
      child.once('close', code => {
        clearTimeout(timeout);
        if (code === 0 && receivedIds.size === expectedIds.size) resolveCompleted();
        else reject(new Error(`Botmux MCP Gateway failed (${code}): ${stderr}; responses=${JSON.stringify(responses)}`));
      });
    });
    child.stdout.on('data', chunk => {
      stdoutTail += String(chunk);
      for (;;) {
        const newline = stdoutTail.indexOf('\n');
        if (newline < 0) break;
        const line = stdoutTail.slice(0, newline).trim();
        stdoutTail = stdoutTail.slice(newline + 1);
        if (!line) continue;
        try {
          const response = JSON.parse(line) as McpResponse;
          responses.push(response);
          if (typeof response.id === 'number') receivedIds.add(response.id);
          if (!inputEnded && receivedIds.size === expectedIds.size) {
            inputEnded = true;
            // A relay needs its stdin open until the asynchronous host connect
            // and responses finish; closing it with the initial write can exit
            // before any request reaches the trusted host.
            child.stdin.end();
          }
        } catch (error) {
          child.kill('SIGKILL');
          rejectCompleted(error instanceof Error ? error : new Error(String(error)));
        }
      }
    });
    child.stdin.write(`${requests.map(request => JSON.stringify(request)).join('\n')}\n`);
    await completed;
    return responses;
  } finally {
    await host.close();
  }
}

async function waitForHealth(url: string, timeoutMs = 8000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastError = '';
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(1000) });
      if (response.ok) return;
      lastError = `${url} returned ${response.status}`;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  fail(`service health failed: ${lastError}`);
}

async function startHttpMcpServer(): Promise<ReturnType<typeof spawn>> {
  const child = spawn(process.execPath, [
    ...typeScriptRuntimeArgs,
    join(repoRoot, 'e2e', 'fixtures', 'http-mcp-server.ts'),
    String(httpMcpPort),
  ], {
    cwd: repoRoot,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  await new Promise<void>((resolveReady, reject) => {
    const timeout = setTimeout(() => reject(new Error(`HTTP MCP fixture did not become ready: ${output}`)), 5000);
    const onData = (chunk: Buffer): void => {
      output += chunk.toString();
      if (!output.includes('READY')) return;
      clearTimeout(timeout);
      resolveReady();
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', chunk => { output += chunk.toString(); });
    child.once('exit', code => {
      clearTimeout(timeout);
      reject(new Error(`HTTP MCP fixture exited before ready (${code}): ${output}`));
    });
  });
  return child;
}

async function stopChild(child: ReturnType<typeof spawn> | undefined): Promise<void> {
  if (!child || child.exitCode !== null) return;
  await new Promise<void>((resolveStopped) => {
    const timeout = setTimeout(() => {
      child.kill('SIGKILL');
      resolveStopped();
    }, 3000);
    child.once('exit', () => {
      clearTimeout(timeout);
      resolveStopped();
    });
    child.kill('SIGTERM');
  });
}

async function stopDemoServicePort(port: number): Promise<void> {
  try {
    const response = await fetch(localServiceHealthUrl(port), { signal: AbortSignal.timeout(1000) });
    if (!response.ok) return;
    const body = await response.json() as { pid?: unknown };
    if (typeof body?.pid === 'number') {
      try { process.kill(body.pid, 'SIGTERM'); } catch { /* already stopped */ }
    }
  } catch {
    return;
  }
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(localServiceHealthUrl(port), { signal: AbortSignal.timeout(500) });
      if (!response.ok) return;
    } catch {
      return;
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
}

async function waitForFile(path: string, label: string, timeoutMs = 15000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (existsSync(path)) return;
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  fail(`${label} did not appear: ${path}`);
}

async function fetchOk(url: string, kind: 'text' | 'json' = 'text', init: RequestInit = {}): Promise<any> {
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(5000) });
  if (!response.ok) fail(`GET ${url} returned ${response.status}`);
  return kind === 'json' ? response.json() : response.text();
}

function dashboardRequest(dashboardUrl: string, pathname: string) {
  const source = new URL(dashboardUrl);
  const url = new URL(`http://127.0.0.1:${source.port || dashboardPort}${pathname}`);
  const token = source.searchParams.get('t');
  if (!token) fail(`dashboard URL missing token: ${dashboardUrl}`);
  return {
    href: url.href,
    init: { headers: { cookie: `botmux_dashboard_token=${token}` } },
  };
}

async function fetchDashboardJson(dashboardUrl: string, pathname: string, init: RequestInit = {}): Promise<any> {
  const request = dashboardRequest(dashboardUrl, pathname);
  return fetchOk(request.href, 'json', {
    ...init,
    headers: {
      ...request.init.headers,
      ...(init.headers ?? {}),
    },
  });
}

async function cleanup(): Promise<void> {
  await stopChild(httpMcpChild);
  try {
    // main() intentionally starts the built-in fleet/dashboard supervisor.
    // Always stop that isolated tree before deleting its HOME, including failures.
    botmux(['stop', '--with-plugin'], { timeout: 30_000 });
  } catch {
    // Best effort.
  }
  try {
    botmux(['plugin', 'service', 'stop', '--all'], { timeout: 30_000 });
  } catch {
    // Best effort.
  }
  if (process.env.BOTMUX_DEMO_KEEP_HOME === '1' && mainSucceeded) {
    console.log(`kept temp HOME: ${tempHome}`);
  } else {
    removeOwnedE2eHome(ownedHome!);
  }
  for (const file of createdTarballs) rmSync(file, { force: true });
  await stopDemoServicePort(manualServicePort);
  await stopDemoServicePort(lifecycleServicePort);
}

async function main(): Promise<void> {
  await stopDemoServicePort(manualServicePort);
  await stopDemoServicePort(lifecycleServicePort);
  mkdirSync(botmuxHome, { recursive: true });
  httpMcpChild = await startHttpMcpServer();
  mkdirSync(dirname(demoBaseSource), { recursive: true });
  cpSync(join(repoRoot, 'packages', 'demo-base'), demoBaseSource, { recursive: true });
  writeJson(join(botmuxHome, 'bots.json'), [
    {
      name: 'demo-bot',
      larkAppId: 'cli_demo_app',
      larkAppSecret: 'demo_secret',
      cliId: 'claude-code',
    },
  ]);

  const invalid = botmux(['plugin', 'install', join(repoRoot, 'packages', 'demo-invalid')], { expectFailure: true });
  assertIncludes(invalid, 'invalid_plugin_service_mode', 'invalid manifest rejection');
  log('invalid manifest rejected before installation');

  const missingMcpSource = join(tempHome, 'fixtures', 'invalid-mcp-path');
  writeJson(join(missingMcpSource, 'package.json'), {
    name: '@botmux/plugin-invalid-mcp-path',
    version: '0.1.0',
    keywords: ['botmux-plugin'],
    botmux: { schemaVersion: 1, id: 'invalid-mcp-path' },
  });
  writeJson(join(missingMcpSource, 'dist', 'mcp', 'index.json'), {
    command: ['node', './mcp/missing.js'],
  });
  const missingMcp = botmux(['plugin', 'install', missingMcpSource], { expectFailure: true });
  assertIncludes(missingMcp, 'plugin_mcp_command_path_not_found', 'missing MCP command path rejection');
  if (existsSync(join(botmuxHome, 'plugins', 'invalid-mcp-path'))) fail('missing MCP path failure left a partial plugin home');

  const templatedMcpSource = join(tempHome, 'fixtures', 'invalid-mcp-template');
  writeJson(join(templatedMcpSource, 'package.json'), {
    name: '@botmux/plugin-invalid-mcp-template',
    version: '0.1.0',
    keywords: ['botmux-plugin'],
    botmux: { schemaVersion: 1, id: 'invalid-mcp-template' },
  });
  writeJson(join(templatedMcpSource, 'dist', 'mcp', 'index.json'), {
    command: ['node', '${sessionId}'],
  });
  const templatedMcp = botmux(['plugin', 'install', templatedMcpSource], { expectFailure: true });
  assertIncludes(templatedMcp, 'unsupported_plugin_mcp_runtime_template', 'runtime MCP template rejection');
  if (existsSync(join(botmuxHome, 'plugins', 'invalid-mcp-template'))) fail('runtime MCP template failure left a partial plugin home');

  const invalidVersionSource = join(tempHome, 'fixtures', 'invalid-version');
  writeJson(join(invalidVersionSource, 'package.json'), {
    name: '@botmux/plugin-invalid-version',
    version: '../../outside',
    keywords: ['botmux-plugin'],
    botmux: { schemaVersion: 1, id: 'invalid-version' },
  });
  const invalidVersion = botmux(['plugin', 'install', invalidVersionSource], { expectFailure: true });
  assertIncludes(invalidVersion, 'invalid_plugin_package_version', 'unsafe package version rejection');
  for (const id of ['invalid-version']) {
    if (existsSync(join(botmuxHome, 'plugins', id))) fail(`${id} failure left a partial plugin home`);
  }
  const missingDistSource = join(tempHome, 'fixtures', 'missing-dist');
  writeJson(join(missingDistSource, 'package.json'), {
    name: '@botmux/plugin-missing-dist',
    version: '0.1.0',
    keywords: ['botmux-plugin'],
    botmux: { schemaVersion: 1, id: 'missing-dist' },
  });
  const missingDist = botmux(['plugin', 'install', missingDistSource], { expectFailure: true });
  assertIncludes(missingDist, 'plugin_dist_not_found', 'missing dist rejection');
  if (existsSync(join(botmuxHome, 'plugins', 'missing-dist'))) fail('missing dist failure left a partial plugin home');
  log('invalid package versions, missing dist, and MCP paths/templates are rejected without partial installation');

  const httpMcpSource = join(tempHome, 'fixtures', 'demo-http');
  writeJson(join(httpMcpSource, 'package.json'), {
    name: '@botmux-ai/plugin-demo-http',
    version: '0.1.0',
    keywords: ['botmux-plugin'],
    botmux: { schemaVersion: 1, id: 'demo-http' },
  });
  writeJson(join(httpMcpSource, 'dist', 'mcp', 'index.json'), {
    transport: 'streamable-http',
    url: `http://127.0.0.1:${httpMcpPort}/mcp`,
  });

  botmux(['plugin', 'install', demoBaseSource]);
  botmux(['plugin', 'install', httpMcpSource]);
  botmux(['plugin', 'install', join(repoRoot, 'packages', 'demo-addon'), '--link']);
  botmux(['plugin', 'install', join(repoRoot, 'packages', 'demo-lifecycle'), '--link']);
  botmux(['plugin', 'install', join(repoRoot, 'packages', 'demo-conflict')]);
  log('local copy and local link installs completed');

  // A previous development install must not make the lifecycle assertion pass stale.
  rmSync(join(repoRoot, 'packages', 'demo-packed', 'dist', 'postinstall-ran.txt'), { force: true });
  const packOut = run('npm', ['pack', '--json', '--pack-destination', tempHome], {
    cwd: join(repoRoot, 'packages', 'demo-packed'),
  });
  const packInfo = JSON.parse(packOut)[0];
  const tarball = join(tempHome, packInfo.filename);
  createdTarballs.push(tarball);
  botmux(['plugin', 'install', `file:${tarball}`]);
  const packedLifecycleMarker = join(botmuxHome, 'plugins', 'demo-packed', 'dist', 'postinstall-ran.txt');
  if (!existsSync(packedLifecycleMarker) || readFileSync(packedLifecycleMarker, 'utf-8') !== 'postinstall ran\n') {
    fail('npm/tarball install did not execute the plugin postinstall lifecycle script');
  }
  log('npm/tarball install completed');

  const list = botmux(['plugin', 'list']);
  assertIncludes(list, 'demo-base', 'plugin list');
  assertIncludes(list, 'demo-addon', 'plugin list');
  assertIncludes(list, 'demo-lifecycle', 'plugin list');
  assertIncludes(list, 'demo-conflict', 'plugin list');
  assertIncludes(list, 'demo-packed', 'plugin list');
  assertIncludes(list, 'demo-http', 'plugin list');
  log('plugin registry lists all fixture plugins');

  const installRegistry = readJson(join(botmuxHome, 'plugins-registry.json'));
  assertJsonPath(installRegistry, 'plugins.demo-base.source.type', 'local', 'demo-base source type');
  assertJsonPath(installRegistry, 'plugins.demo-addon.source.type', 'local', 'demo-addon source type');
  assertJsonPath(installRegistry, 'plugins.demo-lifecycle.source.type', 'local', 'demo-lifecycle source type');
  assertJsonPath(installRegistry, 'plugins.demo-packed.source.type', 'npm', 'demo-packed source type');
  if (lstatSync(join(botmuxHome, 'plugins', 'demo-base', 'dist')).isSymbolicLink()) {
    fail('demo-base copy install unexpectedly used a symlink');
  }
  if (!lstatSync(join(botmuxHome, 'plugins', 'demo-addon', 'dist')).isSymbolicLink()) {
    fail('demo-addon link install did not use a symlink');
  }
  if (!lstatSync(join(botmuxHome, 'plugins', 'demo-lifecycle', 'dist')).isSymbolicLink()) {
    fail('demo-lifecycle link install did not use a symlink');
  }
  for (const pluginId of ['demo-base', 'demo-addon', 'demo-lifecycle', 'demo-conflict', 'demo-packed', 'demo-http']) {
    const installedHome = join(botmuxHome, 'plugins', pluginId);
    if (existsSync(join(installedHome, 'package')) || existsSync(join(installedHome, 'package.json'))) {
      fail(`${pluginId} retained an npm package root after installation`);
    }
  }
  log('install source metadata and dist-only copy/link layouts are correct');

  const codexConfigPath = join(tempHome, '.codex', 'config.toml');
  mkdirSync(dirname(codexConfigPath), { recursive: true });
  writeFileSync(codexConfigPath, [
    '[mcp_servers.keep]',
    'command = "keep-server"',
    '',
    '# >>> botmux plugin demo-base',
    '[mcp_servers."demo-base"]',
    'command = "legacy-base-relative-command"',
    '# <<< botmux plugin demo-base',
    '',
    '# >>> botmux plugin demo-addon',
    '[mcp_servers."demo-addon"]',
    'command = "legacy-addon-relative-command"',
    '# <<< botmux plugin demo-addon',
    '',
  ].join('\n'));

  const dependencyNotEnabled = botmux(['plugin', 'enable', 'demo-addon'], { expectFailure: true });
  assertIncludes(dependencyNotEnabled, '必须先在同一作用域启用依赖 demo-base', 'explicit dependency enable guard');
  botmux(['plugin', 'enable', 'demo-base']);
  botmux(['plugin', 'enable', 'demo-addon']);
  const dependencyStillUsed = botmux(['plugin', 'disable', 'demo-base'], { expectFailure: true });
  assertIncludes(dependencyStillUsed, '以下已启用插件依赖它：demo-addon', 'explicit dependency disable guard');
  botmux(['plugin', 'enable', 'demo-packed']);
  botmux(['plugin', 'enable', 'demo-http']);
  let globalConfig = readJson(join(botmuxHome, 'config.json'));
  let enabledPlugins = new Set(globalConfig.plugins ?? []);
  if (!enabledPlugins.has('demo-base') || !enabledPlugins.has('demo-addon') || !enabledPlugins.has('demo-packed')) {
    fail(`global enable did not write config.json: ${JSON.stringify(globalConfig)}`);
  }
  const baseMaterialized = readJson(join(botmuxHome, 'plugins', 'demo-base', 'materialized.json')) as MaterializedContributions;
  const addonMaterialized = readJson(join(botmuxHome, 'plugins', 'demo-addon', 'materialized.json')) as MaterializedContributions;
  if (!baseMaterialized.mcp?.some(entry => entry.name === 'demo-base')) fail('demo-base MCP was not materialized');
  if (!baseMaterialized.cli?.some(entry => entry.name === 'base:set-config')) fail('demo-base CLI commands were not materialized');
  if (!addonMaterialized.skills?.some(entry => entry.name === 'botmux-demo-addon')) fail('demo-addon skill was not materialized');
  if (!addonMaterialized.mcp?.some(entry => entry.name === 'demo-addon')) fail('demo-addon MCP was not materialized');
  if (!addonMaterialized.dashboard?.some(entry => entry.id === 'demo-addon')) fail('demo-addon dashboard was not materialized');
  if (!addonMaterialized.service?.some(entry => entry.name === 'demo-addon')) fail('demo-addon service was not materialized');

  const gatewayReport = ensureGatewayEntry({
    id: 'codex',
    mcpGateway: { format: 'codex-toml', configPath: codexConfigPath },
  }, {
    command: process.execPath,
    args: [botmuxCli, 'mcp', 'serve'],
  });
  if (gatewayReport.state !== 'installed') fail(`Codex Gateway entry was not installed: ${JSON.stringify(gatewayReport)}`);

  let codexConfig = readFileSync(codexConfigPath, 'utf-8');
  assertIncludes(codexConfig, '[mcp_servers.keep]', 'unrelated Codex MCP server preserved during migration');
  assertIncludes(codexConfig, '# >>> botmux mcp gateway', 'single Botmux Gateway ownership marker');
  assertIncludes(codexConfig, '[mcp_servers.botmux]', 'single Botmux Gateway MCP entry');
  if (codexConfig.includes('legacy-base-relative-command') || codexConfig.includes('legacy-addon-relative-command')) {
    fail(`legacy per-plugin MCP sections survived Gateway migration:\n${codexConfig}`);
  }
  if (codexConfig.includes('[mcp_servers."demo-base"]') || codexConfig.includes('[mcp_servers."demo-addon"]')) {
    fail(`single-plugin MCP entries remain after Gateway installation:\n${codexConfig}`);
  }
  if ((codexConfig.match(/\[mcp_servers\.botmux\]/g) ?? []).length !== 1) {
    fail(`Botmux Gateway entry was installed more than once:\n${codexConfig}`);
  }

  const gatewaySessionId = 'e2e-plugin-gateway-session';
  const gatewayManifest = ensureSessionPluginManifest({
    sessionId: gatewaySessionId,
    bot: { larkAppId: 'cli_demo_app' },
    global: globalConfig,
    dataDir: env.SESSION_DATA_DIR,
  });
  if (!gatewayManifest.pluginIds.includes('demo-addon')) fail('inherited session manifest omitted demo-addon');
  let skillRegistry = existsSync(join(botmuxHome, 'skills', 'registry.json'))
    ? readJson(join(botmuxHome, 'skills', 'registry.json'))
    : { skills: {} };
  if (skillRegistry.skills?.['botmux-demo-addon']) fail('plugin skill polluted the user skill registry');
  const pluginSkillResolution = resolvePluginSkillPackages(gatewayManifest.pluginIds) as { diagnostics: string[]; skills: PluginSkill[] };
  if (pluginSkillResolution.diagnostics.length > 0) {
    fail(`enabled plugin skill resolution failed: ${pluginSkillResolution.diagnostics.join(', ')}`);
  }
  const addonSkill = pluginSkillResolution.skills.find(skill => skill.name === 'botmux-demo-addon');
  if (!addonSkill) fail('enabled demo-addon skill was not resolved for session delivery');
  if (addonSkill.source.type !== 'plugin' || addonSkill.source.pluginId !== 'demo-addon') {
    fail(`plugin skill ownership is wrong: ${JSON.stringify(addonSkill.source)}`);
  }
  const pluginSkillSessionId = gatewaySessionId;
  const preparedPluginSkill = prepareSessionSkillPrompt({
    sessionId: pluginSkillSessionId,
    cliId: 'codex',
    workingDir: repoRoot,
    prompt: 'exercise the demo plugin skill',
    botPolicy: undefined,
    pluginSkills: pluginSkillResolution.skills,
  });
  assertIncludes(preparedPluginSkill.prompt, 'botmux skill show botmux-demo-addon', 'plugin session skill catalog');
  const pluginSkillBody = botmux(['skill', 'show', 'botmux-demo-addon'], {
    env: { ...env, BOTMUX_SESSION_ID: pluginSkillSessionId },
  });
  assertIncludes(pluginSkillBody, '# Botmux Demo Addon', 'plugin session skill read');
  const baseMcpPath = join(botmuxHome, 'plugins', 'demo-base', 'dist', 'mcp', 'server.js');
  const addonMcpPath = join(botmuxHome, 'plugins', 'demo-addon', 'dist', 'mcp', 'server.js');
  assertMcpHandshake(process.execPath, [baseMcpPath], 'demo-base MCP', 'demo-base');
  assertMcpHandshake(addonMcpPath, ['--direct'], 'demo-addon direct executable MCP', 'demo-addon');
  const gatewayResponses = await queryGateway(gatewaySessionId, ['demo-base__echo', 'demo-addon__echo', 'demo-http__echo']);
  const gatewayTools = gatewayResponses.find(response => response?.id === 2)?.result?.tools ?? [];
  const gatewayToolNames = gatewayTools.map(tool => tool.name);
  for (const name of [
    'demo-base__echo',
    'demo-addon__echo',
    'demo-base_unique',
    'demo-addon_unique',
    'demo-http_unique',
  ]) {
    if (!gatewayToolNames.includes(name)) fail(`Gateway tools/list omitted ${name}: ${JSON.stringify(gatewayToolNames)}`);
  }
  for (const [id, prefix] of [[3, 'demo-base:echo'], [4, 'demo-addon:echo'], [5, 'demo-http:echo']] as const) {
    const text = gatewayResponses.find(response => response?.id === id)?.result?.content?.[0]?.text ?? '';
    assertIncludes(text, prefix, `Gateway routed ${prefix}`);
  }
  log('single Gateway entry aggregates stdio and Streamable HTTP MCPs, aliases collisions, and routes tool calls');
  botmux(['plugin', 'disable', 'demo-http']);

  const updatedBaseMcp = readJson(join(demoBaseSource, 'dist', 'mcp', 'index.json'));
  updatedBaseMcp.env.DEMO_MCP_REVISION = '2';
  writeJson(join(demoBaseSource, 'dist', 'mcp', 'index.json'), updatedBaseMcp);
  botmux(['plugin', 'install', demoBaseSource]);
  codexConfig = readFileSync(codexConfigPath, 'utf-8');
  if ((codexConfig.match(/\[mcp_servers\.botmux\]/g) ?? []).length !== 1) fail('plugin reinstall changed the stable Gateway entry');
  assertMcpHandshake(process.execPath, [baseMcpPath], 'reinstalled demo-base MCP', 'demo-base');
  const refreshedSessionId = 'e2e-plugin-gateway-refreshed';
  ensureSessionPluginManifest({
    sessionId: refreshedSessionId,
    bot: { larkAppId: 'cli_demo_app' },
    global: readJson(join(botmuxHome, 'config.json')),
    dataDir: env.SESSION_DATA_DIR,
  });
  const refreshed = await queryGateway(refreshedSessionId, ['demo-base__echo']);
  assertIncludes(refreshed.find(response => response?.id === 3)?.result?.content?.[0]?.text ?? '', 'revision=2', 'reinstalled MCP revision');
  log('reinstalling an enabled plugin refreshes the next Gateway process without rewriting CLI config');

  botmux(['plugin', 'disable', 'demo-addon']);
  globalConfig = readJson(join(botmuxHome, 'config.json'));
  if (globalConfig.plugins?.includes('demo-addon')) fail('global disable did not remove plugin from config.json');
  if (existsSync(join(botmuxHome, 'plugins', 'demo-addon', 'materialized.json'))) {
    fail('global disable did not remove materialized.json');
  }
  skillRegistry = existsSync(join(botmuxHome, 'skills', 'registry.json'))
    ? readJson(join(botmuxHome, 'skills', 'registry.json'))
    : { skills: {} };
  if (skillRegistry.skills?.['botmux-demo-addon']) fail('disabled plugin skill appeared in the user skill registry');
  const disabledPluginSkills = resolvePluginSkillPackages(globalConfig.plugins ?? []) as { skills: PluginSkill[] };
  if (disabledPluginSkills.skills.some(skill => skill.source.type === 'plugin' && skill.source.pluginId === 'demo-addon')) {
    fail('disabled plugin still contributed skills to new sessions');
  }
  codexConfig = existsSync(codexConfigPath) ? readFileSync(codexConfigPath, 'utf-8') : '';
  assertIncludes(codexConfig, '[mcp_servers.botmux]', 'global disable preserves the stable Gateway entry');
  const disabledGeneration = prepareCliPluginGeneration({
    sessionId: gatewaySessionId,
    bot: { larkAppId: 'cli_demo_app' },
    global: globalConfig,
    dataDir: env.SESSION_DATA_DIR,
    cliId: 'codex',
    adapter: { id: 'codex' },
    workingDir: repoRoot,
    prompt: 'after disabling demo-addon',
    replacesPriorGeneration: true,
  });
  if (disabledGeneration.pluginManifest.pluginIds.includes('demo-addon')) fail('same-session CLI refresh retained disabled demo-addon');
  assertIncludes(disabledGeneration.prompt, '<botmux_skills_refresh>', 'same-session Skill refresh marker');
  const disabledGatewayTools = (await queryGateway(gatewaySessionId)).find(response => response?.id === 2)?.result?.tools ?? [];
  const disabledGatewayNames = disabledGatewayTools.map(tool => tool.name);
  if (disabledGatewayNames.some(name => name.startsWith('demo-addon'))) {
    fail(`disabled plugin still contributed MCP tools: ${JSON.stringify(disabledGatewayNames)}`);
  }
  if (!disabledGatewayNames.includes('echo') || !disabledGatewayNames.includes('demo-base_unique')) {
    fail(`remaining MCP did not keep native tool names after collision disappeared: ${JSON.stringify(disabledGatewayNames)}`);
  }
  botmux(['plugin', 'enable', 'demo-addon']);
  globalConfig = readJson(join(botmuxHome, 'config.json'));
  const reenabledGeneration = prepareCliPluginGeneration({
    sessionId: gatewaySessionId,
    bot: { larkAppId: 'cli_demo_app' },
    global: globalConfig,
    dataDir: env.SESSION_DATA_DIR,
    cliId: 'codex',
    adapter: { id: 'codex' },
    workingDir: repoRoot,
    prompt: 'after enabling demo-addon',
    replacesPriorGeneration: true,
  });
  assertIncludes(reenabledGeneration.prompt, 'botmux skill show botmux-demo-addon', 'same-session refreshed Skill catalog');
  const reenabledGatewayNames = ((await queryGateway(gatewaySessionId)).find(response => response?.id === 2)?.result?.tools ?? []).map(tool => tool.name);
  if (!reenabledGatewayNames.some(name => name.startsWith('demo-addon'))) {
    fail(`same-session CLI refresh did not load re-enabled MCPs: ${JSON.stringify(reenabledGatewayNames)}`);
  }
  log('plugin skills stay registry-isolated and follow current CLI-generation bindings');
  log('restarting the same CLI session refreshes Skills and MCPs from current plugin bindings');

  const botToggleWhileGlobal = botmux(['plugin', 'disable', 'demo-addon', '--bot', 'demo-bot'], { expectFailure: true });
  assertIncludes(botToggleWhileGlobal, '已全局启用', 'Bot-scoped toggle guard while globally enabled');
  botmux(['plugin', 'disable', 'demo-addon']);
  botmux(['plugin', 'enable', 'demo-addon', '--bot', 'demo-bot']);
  let botConfig = readJson(join(botmuxHome, 'bots.json'))[0];
  if (!Array.isArray(botConfig.plugins) || !botConfig.plugins.includes('demo-addon')) {
    fail(`Bot-scoped enable did not add demo-addon: ${JSON.stringify(botConfig)}`);
  }
  if (readJson(join(botmuxHome, 'config.json')).plugins?.includes('demo-addon')) {
    fail('Bot-scoped enable unexpectedly changed machine defaults');
  }
  const botScopedSessionId = 'e2e-plugin-gateway-bot-scope';
  ensureSessionPluginManifest({
    sessionId: botScopedSessionId,
    bot: botConfig,
    global: readJson(join(botmuxHome, 'config.json')),
    dataDir: env.SESSION_DATA_DIR,
  });
  const botScopedNames = ((await queryGateway(botScopedSessionId)).find(response => response?.id === 2)?.result?.tools ?? []).map(tool => tool.name);
  if (!botScopedNames.some(name => name.startsWith('demo-addon'))) {
    fail(`Bot-scoped enabled plugin was missing from Gateway: ${JSON.stringify(botScopedNames)}`);
  }
  botmux(['plugin', 'disable', 'demo-addon', '--bot', 'demo-bot']);
  botConfig = readJson(join(botmuxHome, 'bots.json'))[0];
  if (botConfig.plugins?.includes('demo-addon')) fail('Bot-scoped disable did not remove the exact binding');
  const botDisabledSessionId = 'e2e-plugin-gateway-bot-disabled';
  ensureSessionPluginManifest({
    sessionId: botDisabledSessionId,
    bot: botConfig,
    global: readJson(join(botmuxHome, 'config.json')),
    dataDir: env.SESSION_DATA_DIR,
  });
  const botDisabledNames = ((await queryGateway(botDisabledSessionId)).find(response => response?.id === 2)?.result?.tools ?? []).map(tool => tool.name);
  if (botDisabledNames.some(name => name.startsWith('demo-addon'))) {
    fail(`Bot-scoped disabled plugin leaked into Gateway: ${JSON.stringify(botDisabledNames)}`);
  }
  botmux(['plugin', 'enable', 'demo-addon']);
  log('Bot-scoped enable/disable is available only while the plugin is not globally enabled');

  assertIncludes(botmux(['base:set-config', 'base-token', 'nested-token']), 'base-token', 'base config command');
  assertIncludes(botmux(['base:show-config']), 'nested-token', 'base show config command');
  assertIncludes(botmux(['addon:ping', 'hello']), 'demo-addon', 'addon command');
  assertIncludes(botmux(['packed:ping']), 'demo-packed ok', 'packed command');
  log('plugin CLI commands and config API work');

  botmux(['plugin', 'enable', 'demo-conflict']);
  const cliConflict = botmux(['addon:ping'], { expectFailure: true });
  assertIncludes(cliConflict, '插件 CLI 命令冲突', 'CLI conflict detection');
  botmux(['plugin', 'disable', 'demo-conflict']);
  log('plugin CLI command conflict detection works');

  const registry = readJson(join(botmuxHome, 'plugins-registry.json'));
  const addon = registry.plugins['demo-addon'];
  if (!addon.contributions?.dashboard?.[0]?.entry) fail('dashboard contribution entry missing');
  if (addon.contributions?.worker || addon.contributions?.daemon) {
    fail(`phase-two runtime entries leaked into MVP contributions: ${JSON.stringify(addon.contributions)}`);
  }
  const addonRuntime = join(botmuxHome, 'plugins', 'demo-addon', 'dist');
  if (!existsSync(join(addonRuntime, 'dashboard', 'index.js'))) fail('dashboard React entry file missing after install');
  log('dashboard React entry is installed from the dist-only runtime');

  const serviceStatus = botmux(['plugin', 'service', 'status']);
  assertIncludes(serviceStatus, 'demo-addon: status (stopped) mode=auto', 'auto service status');
  assertIncludes(serviceStatus, `url=${serviceOpenUrl(manualServicePort)}`, 'auto service open url');
  assertIncludes(serviceStatus, 'demo-lifecycle: status (stopped) mode=manual', 'manual service status');
  assertIncludes(serviceStatus, `url=${serviceOpenUrl(lifecycleServicePort)}`, 'manual service open url');
  botmux(['plugin', 'service', 'start', 'demo-addon'], { timeout: 60_000 });
  await waitForHealth(localServiceHealthUrl(manualServicePort));
  const firstServiceHealth = await fetchOk(localServiceHealthUrl(manualServicePort), 'json');
  botmux(['plugin', 'service', 'start', 'demo-addon'], { timeout: 60_000 });
  const secondServiceHealth = await fetchOk(localServiceHealthUrl(manualServicePort), 'json');
  if (secondServiceHealth.pid !== firstServiceHealth.pid) {
    fail(`auto service ensure should be idempotent: ${firstServiceHealth.pid} -> ${secondServiceHealth.pid}`);
  }
  if (!existsSync(join(botmuxHome, 'plugins', 'demo-addon', 'service.json'))) fail('auto service state file missing');
  const autoServiceState = readJson(join(botmuxHome, 'plugins', 'demo-addon', 'service.json'));
  if (autoServiceState.processName !== 'botmux-plugin-demo-addon' || autoServiceState.supervisor !== 'builtin') {
    fail('auto service built-in supervisor identity was not derived from plugin id');
  }
  const onlineServiceStatus = botmux(['plugin', 'service', 'status']);
  assertIncludes(onlineServiceStatus, 'demo-addon: status (online)', 'auto service online status');
  assertIncludes(onlineServiceStatus, `url=${serviceOpenUrl(manualServicePort)}`, 'auto service online open url');
  botmux(['plugin', 'service', 'stop', 'demo-addon'], { timeout: 60_000 });
  const stoppedServiceStatus = botmux(['plugin', 'service', 'status']);
  assertIncludes(stoppedServiceStatus, 'demo-addon: status (stopped)', 'auto service stopped status');
  botmux(['plugin', 'service', 'start', 'demo-lifecycle'], { timeout: 60_000 });
  await waitForHealth(localServiceHealthUrl(lifecycleServicePort));
  const firstLifecycleHealth = await fetchOk(localServiceHealthUrl(lifecycleServicePort), 'json');
  botmux(['plugin', 'service', 'start', 'demo-lifecycle'], { timeout: 60_000 });
  const secondLifecycleHealth = await fetchOk(localServiceHealthUrl(lifecycleServicePort), 'json');
  if (secondLifecycleHealth.pid !== firstLifecycleHealth.pid) {
    fail(`manual service ensure should be idempotent: ${firstLifecycleHealth.pid} -> ${secondLifecycleHealth.pid}`);
  }
  if (!existsSync(join(botmuxHome, 'plugins', 'demo-lifecycle', 'service.json'))) fail('manual service state file missing');
  botmux(['plugin', 'service', 'stop', 'demo-lifecycle'], { timeout: 60_000 });
  log('auto and manual service status/start/stop work, and start ensure is idempotent');

  writeJson(join(botmuxHome, 'bots.json'), []);
  botmux(['start'], { timeout: 120_000 });
  await waitForHealth(localServiceHealthUrl(manualServicePort));
  const afterBotmuxStartStatus = botmux(['plugin', 'service', 'status']);
  assertIncludes(afterBotmuxStartStatus, 'demo-addon: status (online)', 'default botmux start starts auto service');
  assertIncludes(afterBotmuxStartStatus, 'demo-lifecycle: status (stopped)', 'default botmux start preserves stopped manual service');
  await waitForFile(join(botmuxHome, '.dashboard-secret'), 'dashboard secret');
  await waitForFile(join(botmuxHome, '.dashboard-port'), 'dashboard port file');
  const dashboardUrl = botmux(['dashboard'], { timeout: 60_000 }).split(/\s+/).find(part => part.startsWith('http'));
  if (!dashboardUrl) fail('botmux dashboard did not return a URL');
  const dashboardApi = dashboardRequest(dashboardUrl, '/api/plugins/dashboard');
  let dashboardPayload = await fetchOk(dashboardApi.href, 'json', dashboardApi.init) as DashboardPayload;
  if (!dashboardPayload.plugins?.some(entry => entry.pluginId === 'demo-addon' && entry.id === 'demo-addon')) {
    fail(`dashboard API did not list demo-addon: ${JSON.stringify(dashboardPayload)}`);
  }
  writeJson(join(botmuxHome, 'bots.json'), [
    {
      name: 'demo-bot',
      larkAppId: 'cli_demo_app',
      larkAppSecret: 'demo_secret',
      cliId: 'claude-code',
    },
  ]);
  let pluginManagement = await fetchDashboardJson(dashboardUrl, '/api/plugins') as PluginManagement;
  const managedAddon = () => pluginManagement.plugins?.find(plugin => plugin.id === 'demo-addon');
  const managedLifecycle = () => pluginManagement.plugins?.find(plugin => plugin.id === 'demo-lifecycle');
  if (!managedAddon()) fail(`plugin management API did not list demo-addon: ${JSON.stringify(pluginManagement)}`);
  if (!managedLifecycle()) fail(`plugin management API did not list demo-lifecycle: ${JSON.stringify(pluginManagement)}`);
  const managedAddonDependencies = managedAddon()?.dependencies;
  if (!Array.isArray(managedAddonDependencies) || managedAddonDependencies.join(',') !== 'demo-base') {
    fail(`plugin management API did not expose dependency ids: ${JSON.stringify(managedAddon())}`);
  }
  if (managedAddon()?.pinnedToSidebar) fail('plugin dashboard must not be pinned before the user opts in');
  pluginManagement = await fetchDashboardJson(dashboardUrl, '/api/plugins/demo-addon/pin', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ pinned: true }),
  });
  if (!managedAddon()?.pinnedToSidebar) fail('dashboard Pin toggle did not persist on the plugin card');
  dashboardPayload = await fetchOk(dashboardApi.href, 'json', dashboardApi.init);
  if (!dashboardPayload.plugins?.some(entry => entry.pluginId === 'demo-addon' && entry.pinned === true)) {
    fail(`pinned plugin dashboard did not appear in sidebar metadata: ${JSON.stringify(dashboardPayload)}`);
  }
  const noDashboardPin = dashboardRequest(dashboardUrl, '/api/plugins/demo-base/pin');
  const noDashboardPinResponse = await fetch(noDashboardPin.href, {
    method: 'PUT',
    headers: { ...noDashboardPin.init.headers, 'content-type': 'application/json' },
    body: JSON.stringify({ pinned: true }),
    signal: AbortSignal.timeout(5000),
  });
  if (noDashboardPinResponse.status !== 409) {
    fail(`plugin without dashboard accepted Pin request: ${noDashboardPinResponse.status}`);
  }
  pluginManagement = await fetchDashboardJson(dashboardUrl, '/api/plugins/demo-addon/pin', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ pinned: false }),
  });
  if (managedAddon()?.pinnedToSidebar) fail('dashboard unpin did not remove the plugin from sidebar metadata');
  dashboardPayload = await fetchOk(dashboardApi.href, 'json', dashboardApi.init);
  if (dashboardPayload.plugins?.some(entry => entry.pluginId === 'demo-addon' && entry.pinned === true)) {
    fail(`unpinned plugin dashboard remained pinned: ${JSON.stringify(dashboardPayload)}`);
  }
  log('dashboard plugin Pin is opt-in, persistent, reversible, and rejects plugins without a dashboard');
  const autoReport = managedAddon()?.serviceReport;
  const manualReport = managedLifecycle()?.serviceReport;
  if (!autoReport || autoReport.status !== 'online') {
    fail(`plugin management API did not report online auto service after botmux start: ${JSON.stringify(pluginManagement)}`);
  }
  if (!manualReport || manualReport.status !== 'stopped') {
    fail(`plugin management API did not report stopped manual service after botmux start: ${JSON.stringify(pluginManagement)}`);
  }
  if (autoReport.openUrl !== serviceOpenUrl(manualServicePort) || autoReport.healthUrl !== serviceHealthUrl(manualServicePort)) {
    fail(`plugin management API did not report auto service URLs: ${JSON.stringify(pluginManagement)}`);
  }
  if (manualReport.openUrl !== serviceOpenUrl(lifecycleServicePort) || manualReport.healthUrl !== serviceHealthUrl(lifecycleServicePort)) {
    fail(`plugin management API did not report manual service URLs: ${JSON.stringify(pluginManagement)}`);
  }
  if (!managedAddon()?.enabledGlobal) fail('dashboard did not report globally enabled demo-addon');
  const dashboardBotToggleWhileGlobal = dashboardRequest(dashboardUrl, '/api/plugins/demo-addon/bots/cli_demo_app');
  const dashboardBotToggleWhileGlobalResponse = await fetch(dashboardBotToggleWhileGlobal.href, {
    method: 'PUT',
    headers: { ...dashboardBotToggleWhileGlobal.init.headers, 'content-type': 'application/json' },
    body: JSON.stringify({ enabled: false }),
    signal: AbortSignal.timeout(5000),
  });
  if (dashboardBotToggleWhileGlobalResponse.status !== 409) {
    fail(`dashboard accepted a Bot toggle while the plugin was globally enabled: ${dashboardBotToggleWhileGlobalResponse.status}`);
  }
  const dashboardDependencyDisable = dashboardRequest(dashboardUrl, '/api/plugins/demo-base/global');
  const dashboardDependencyDisableResponse = await fetch(dashboardDependencyDisable.href, {
    method: 'PUT',
    headers: { ...dashboardDependencyDisable.init.headers, 'content-type': 'application/json' },
    body: JSON.stringify({ enabled: false }),
    signal: AbortSignal.timeout(5000),
  });
  if (dashboardDependencyDisableResponse.status !== 409) {
    fail(`dashboard allowed disabling a dependency still in use: ${dashboardDependencyDisableResponse.status}`);
  }
  pluginManagement = await fetchDashboardJson(dashboardUrl, '/api/plugins/demo-addon/global', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ enabled: false }),
  });
  if (managedAddon()?.enabledGlobal) fail('dashboard global toggle did not disable demo-addon');
  if (!pluginManagement.bots?.some(bot => bot.id === 'cli_demo_app')) {
    fail(`dashboard did not expose Bot plugin scope: ${JSON.stringify(pluginManagement)}`);
  }
  pluginManagement = await fetchDashboardJson(dashboardUrl, '/api/plugins/demo-addon/bots/cli_demo_app', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ enabled: true }),
  });
  if (managedAddon()?.enabledByBot?.cli_demo_app !== true) {
    fail(`dashboard Bot toggle did not enable demo-addon: ${JSON.stringify(pluginManagement)}`);
  }
  if (managedAddon()?.enabledGlobal) fail('dashboard Bot toggle changed machine defaults');
  pluginManagement = await fetchDashboardJson(dashboardUrl, '/api/plugins/demo-addon/bots/cli_demo_app', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ enabled: false }),
  });
  if (managedAddon()?.enabledByBot?.cli_demo_app !== false) fail('dashboard Bot toggle did not disable demo-addon');
  pluginManagement = await fetchDashboardJson(dashboardUrl, '/api/plugins/demo-addon/global', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ enabled: true }),
  });
  if (!managedAddon()?.enabledGlobal) fail('dashboard global toggle did not re-enable demo-addon');
  pluginManagement = await fetchDashboardJson(dashboardUrl, '/api/plugins/demo-addon/services/stop', { method: 'POST' });
  if (managedAddon()?.serviceReport?.status !== 'stopped') {
    fail(`dashboard service stop did not stop addon service: ${JSON.stringify(pluginManagement)}`);
  }
  pluginManagement = await fetchDashboardJson(dashboardUrl, '/api/plugins/demo-addon/services/start', { method: 'POST' });
  await waitForHealth(localServiceHealthUrl(manualServicePort));
  if (managedAddon()?.serviceReport?.status !== 'online') {
    fail(`dashboard service start did not start addon service: ${JSON.stringify(pluginManagement)}`);
  }
  pluginManagement = await fetchDashboardJson(dashboardUrl, '/api/plugins/demo-lifecycle/services/stop', { method: 'POST' });
  if (managedLifecycle()?.serviceReport?.status !== 'stopped') {
    fail(`dashboard service stop did not stop manual service: ${JSON.stringify(pluginManagement)}`);
  }
  pluginManagement = await fetchDashboardJson(dashboardUrl, '/api/plugins/demo-lifecycle/services/start', { method: 'POST' });
  await waitForHealth(localServiceHealthUrl(lifecycleServicePort));
  if (managedLifecycle()?.serviceReport?.status !== 'online') {
    fail(`dashboard service start did not start manual service: ${JSON.stringify(pluginManagement)}`);
  }
  writeJson(join(botmuxHome, 'bots.json'), []);
  log('dashboard plugin management API switches machine/Bot scopes and controls services');
  const dashboardReactAsset = dashboardRequest(dashboardUrl, '/plugins/demo-addon/dashboard/index.js');
  const dashboardJs = await fetchOk(dashboardReactAsset.href, 'text', dashboardReactAsset.init);
  assertIncludes(dashboardJs, 'Demo dashboard loaded', 'dashboard React module');
  const autoBeforeDefaultRestart = await fetchOk(localServiceHealthUrl(manualServicePort), 'json');
  const manualBeforeDefaultRestart = await fetchOk(localServiceHealthUrl(lifecycleServicePort), 'json');
  botmux(['restart'], { timeout: 120_000 });
  await waitForHealth(localServiceHealthUrl(manualServicePort));
  await waitForHealth(localServiceHealthUrl(lifecycleServicePort));
  const autoAfterDefaultRestart = await fetchOk(localServiceHealthUrl(manualServicePort), 'json');
  const manualAfterDefaultRestart = await fetchOk(localServiceHealthUrl(lifecycleServicePort), 'json');
  if (autoAfterDefaultRestart.pid !== autoBeforeDefaultRestart.pid) {
    fail(`default botmux restart should not restart auto plugin service without --with-plugin: ${autoBeforeDefaultRestart.pid} -> ${autoAfterDefaultRestart.pid}`);
  }
  if (manualAfterDefaultRestart.pid !== manualBeforeDefaultRestart.pid) {
    fail(`default botmux restart should not restart manual plugin service: ${manualBeforeDefaultRestart.pid} -> ${manualAfterDefaultRestart.pid}`);
  }
  botmux(['restart', '--with-plugin'], { timeout: 120_000 });
  await waitForHealth(localServiceHealthUrl(manualServicePort));
  await waitForHealth(localServiceHealthUrl(lifecycleServicePort));
  const autoAfterServiceRestart = await fetchOk(localServiceHealthUrl(manualServicePort), 'json');
  const manualAfterServiceRestart = await fetchOk(localServiceHealthUrl(lifecycleServicePort), 'json');
  if (autoAfterServiceRestart.pid === autoAfterDefaultRestart.pid) {
    fail(`botmux restart --with-plugin should restart auto plugin service: pid stayed ${autoAfterServiceRestart.pid}`);
  }
  if (manualAfterServiceRestart.pid !== manualAfterDefaultRestart.pid) {
    fail(`botmux restart --with-plugin should not restart manual plugin service: ${manualAfterDefaultRestart.pid} -> ${manualAfterServiceRestart.pid}`);
  }
  botmux(['stop'], { timeout: 120_000 });
  const afterDefaultStopStatus = botmux(['plugin', 'service', 'status']);
  assertIncludes(afterDefaultStopStatus, 'demo-addon: status (online)', 'auto service preserved after default botmux stop');
  assertIncludes(afterDefaultStopStatus, 'demo-lifecycle: status (online)', 'manual service preserved after default botmux stop');
  botmux(['stop', '--with-plugin'], { timeout: 120_000 });
  const afterWithPluginStopStatus = botmux(['plugin', 'service', 'status']);
  assertIncludes(afterWithPluginStopStatus, 'demo-addon: status (stopped)', 'auto service stopped after botmux stop --with-plugin');
  assertIncludes(afterWithPluginStopStatus, 'demo-lifecycle: status (online)', 'manual service preserved after botmux stop --with-plugin');
  botmux(['start'], { timeout: 120_000 });
  await waitForHealth(localServiceHealthUrl(manualServicePort));
  const afterFinalStartStatus = botmux(['plugin', 'service', 'status']);
  assertIncludes(afterFinalStartStatus, 'demo-addon: status (online)', 'auto service started after botmux start');
  assertIncludes(afterFinalStartStatus, 'demo-lifecycle: status (online)', 'manual service still online after botmux start');
  log('auto services follow botmux start and --with-plugin stop/restart, manual services stay manual, and the React dashboard route works');

  const blocked = botmux(['plugin', 'uninstall', 'demo-base'], { expectFailure: true });
  assertIncludes(blocked, '以下已启用插件依赖它', 'dependency uninstall guard');
  botmux(['plugin', 'disable', 'demo-addon']);
  botmux(['plugin', 'uninstall', 'demo-base']);
  const missingDependency = botmux(['plugin', 'enable', 'demo-addon'], { expectFailure: true });
  assertIncludes(missingDependency, '依赖 demo-base，但该依赖尚未安装', 'missing dependency enable guard');
  log('dependencies require explicit enablement and only active dependents block disable or uninstall');

  const runningServiceUninstall = botmux(['plugin', 'uninstall', 'demo-addon', '--force'], {
    expectFailure: true,
    timeout: 60_000,
  });
  assertIncludes(runningServiceUninstall, '插件服务仍在运行', 'running service uninstall safety guard');
  botmux(['plugin', 'service', 'stop', 'demo-addon'], { timeout: 60_000 });
  botmux(['plugin', 'service', 'stop', 'demo-lifecycle'], { timeout: 60_000 });
  log('force uninstall still requires explicit service shutdown');

  botmux(['plugin', 'uninstall', 'demo-conflict', '--force'], { timeout: 60_000 });
  botmux(['plugin', 'uninstall', 'demo-addon', '--force'], { timeout: 60_000 });
  botmux(['plugin', 'uninstall', 'demo-lifecycle', '--force'], { timeout: 60_000 });
  botmux(['plugin', 'uninstall', 'demo-packed', '--force'], { timeout: 60_000 });
  botmux(['plugin', 'uninstall', 'demo-http', '--force'], { timeout: 60_000 });
  const finalRegistry = readJson(join(botmuxHome, 'plugins-registry.json'));
  if (Object.keys(finalRegistry.plugins ?? {}).length !== 0) fail('registry not empty after uninstall');
  const finalSkillRegistry = existsSync(join(botmuxHome, 'skills', 'registry.json'))
    ? readJson(join(botmuxHome, 'skills', 'registry.json'))
    : { skills: {} };
  if (finalSkillRegistry.skills?.['botmux-demo-addon']) fail('plugin skill polluted the user registry after uninstall');
  const finalCodexConfig = existsSync(codexConfigPath) ? readFileSync(codexConfigPath, 'utf-8') : '';
  if (finalCodexConfig.includes('demo-base') || finalCodexConfig.includes('demo-addon')) {
    fail(`plugin MCP entries remain after uninstall:\n${finalCodexConfig}`);
  }
  log('uninstall removes plugin registry entries, homes, bindings, service state, and MCP state without touching user skills');

  console.log('\nCONFORMANCE_OK');
  console.log(`steps=${steps.length}`);
}

try {
  await main();
  mainSucceeded = true;
} finally {
  await cleanup();
}
