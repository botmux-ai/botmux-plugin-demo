import { spawnSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function argValue(name, fallback) {
  const idx = process.argv.indexOf(name);
  return idx >= 0 ? process.argv[idx + 1] : fallback;
}

const botmuxRepo = resolve(argValue('--botmux-repo', process.env.BOTMUX_REPO ?? join(repoRoot, '..', 'botmux')));
const botmuxCli = join(botmuxRepo, 'dist', 'cli.js');
if (!existsSync(botmuxCli)) {
  throw new Error(`botmux dist CLI not found: ${botmuxCli}. Run "pnpm build" in the botmux repo first.`);
}

async function findFreePort() {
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

const tempHome = mkdtempSync(join(tmpdir(), 'botmux-plugin-demo-'));
const botmuxHome = join(tempHome, '.botmux');
const dashboardPort = String(await findFreePort());
const manualServicePort = await findFreePort();
const lifecycleServicePort = await findFreePort();
const env = {
  ...process.env,
  HOME: tempHome,
  BOTMUX_REQUIRE_MENTION_DECISION: 'false',
  BOTMUX_DASHBOARD_HOST: '127.0.0.1',
  BOTMUX_DASHBOARD_PORT: dashboardPort,
  BOTMUX_DEMO_ADDON_SERVICE_PORT: String(manualServicePort),
  BOTMUX_DEMO_LIFECYCLE_SERVICE_PORT: String(lifecycleServicePort),
};
process.env.HOME = tempHome;
process.env.BOTMUX_DASHBOARD_HOST = env.BOTMUX_DASHBOARD_HOST;
process.env.BOTMUX_DASHBOARD_PORT = env.BOTMUX_DASHBOARD_PORT;

const { config: botmuxConfig } = await import(pathToFileURL(join(botmuxRepo, 'dist', 'config.js')).href);
const serviceHost = botmuxConfig.dashboard.externalHost;
const serviceOpenUrl = port => `http://${serviceHost}:${port}/`;
const serviceHealthUrl = port => `http://${serviceHost}:${port}/health`;
const localServiceHealthUrl = port => `http://127.0.0.1:${port}/health`;

const createdTarballs = [];
const steps = [];

function log(step) {
  steps.push(step);
  console.log(`✓ ${step}`);
}

function fail(message) {
  throw new Error(message);
}

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf-8'));
}

function writeJson(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(value, null, 2) + '\n');
}

function run(command, args, options = {}) {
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

function botmux(args, options = {}) {
  return run(process.execPath, [botmuxCli, ...args], options);
}

function assertIncludes(text, needle, label) {
  if (!text.includes(needle)) fail(`${label} missing ${JSON.stringify(needle)}\n${text}`);
}

function assertJsonPath(value, path, expected, label) {
  let current = value;
  for (const part of path.split('.')) current = current?.[part];
  if (current !== expected) fail(`${label}: expected ${path}=${JSON.stringify(expected)}, got ${JSON.stringify(current)}`);
}

async function waitForHealth(url, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  let lastError = '';
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(1000) });
      if (response.ok) return;
      lastError = `${url} returned ${response.status}`;
    } catch (error) {
      lastError = error?.message ?? String(error);
    }
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  fail(`service health failed: ${lastError}`);
}

async function stopDemoServicePort(port) {
  try {
    const response = await fetch(localServiceHealthUrl(port), { signal: AbortSignal.timeout(1000) });
    if (!response.ok) return;
    const body = await response.json();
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

async function waitForFile(path, label, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (existsSync(path)) return;
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  fail(`${label} did not appear: ${path}`);
}

async function fetchOk(url, kind = 'text', init = {}) {
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(5000) });
  if (!response.ok) fail(`GET ${url} returned ${response.status}`);
  return kind === 'json' ? response.json() : response.text();
}

function dashboardRequest(dashboardUrl, pathname) {
  const source = new URL(dashboardUrl);
  const url = new URL(`http://127.0.0.1:${source.port || dashboardPort}${pathname}`);
  const token = source.searchParams.get('t');
  if (!token) fail(`dashboard URL missing token: ${dashboardUrl}`);
  return {
    href: url.href,
    init: { headers: { cookie: `botmux_dashboard_token=${token}` } },
  };
}

async function fetchDashboardJson(dashboardUrl, pathname, init = {}) {
  const request = dashboardRequest(dashboardUrl, pathname);
  return fetchOk(request.href, 'json', {
    ...init,
    headers: {
      ...request.init.headers,
      ...(init.headers ?? {}),
    },
  });
}

async function cleanup() {
  try {
    botmux(['plugin', 'service', 'stop', '--all'], { timeout: 30_000 });
  } catch {
    // Best effort.
  }
  try {
    run('npx', ['pm2', 'kill'], {
      env: { ...env, PM2_HOME: join(botmuxHome, 'pm2') },
      timeout: 30_000,
    });
  } catch {
    // Best effort.
  }
  if (process.env.BOTMUX_DEMO_KEEP_HOME !== '1') {
    rmSync(tempHome, { recursive: true, force: true });
  } else {
    console.log(`kept temp HOME: ${tempHome}`);
  }
  for (const file of createdTarballs) rmSync(file, { force: true });
  await stopDemoServicePort(manualServicePort);
  await stopDemoServicePort(lifecycleServicePort);
  rmSync(join(repoRoot, 'packages', 'demo-addon', 'service-state.json'), { force: true });
  rmSync(join(repoRoot, 'packages', 'demo-lifecycle', 'service-state.json'), { force: true });
}

async function main() {
  await stopDemoServicePort(manualServicePort);
  await stopDemoServicePort(lifecycleServicePort);
  mkdirSync(botmuxHome, { recursive: true });
  writeJson(join(botmuxHome, 'bots.json'), [
    {
      name: 'demo-bot',
      larkAppId: 'cli_demo_app',
      larkAppSecret: 'demo_secret',
      cliId: 'claude-code',
    },
  ]);

  const invalid = botmux(['plugin', 'install', join(repoRoot, 'packages', 'demo-invalid')], { expectFailure: true });
  assertIncludes(invalid, 'plugin_main_escapes_root', 'invalid manifest rejection');
  log('invalid manifest rejected before installation');

  botmux(['plugin', 'install', join(repoRoot, 'packages', 'demo-base')]);
  botmux(['plugin', 'install', join(repoRoot, 'packages', 'demo-addon'), '--link']);
  botmux(['plugin', 'install', join(repoRoot, 'packages', 'demo-lifecycle'), '--link']);
  botmux(['plugin', 'install', join(repoRoot, 'packages', 'demo-conflict')]);
  log('local copy and local link installs completed');

  const packOut = run('npm', ['pack', '--json', '--pack-destination', tempHome], {
    cwd: join(repoRoot, 'packages', 'demo-packed'),
  });
  const packInfo = JSON.parse(packOut)[0];
  const tarball = join(tempHome, packInfo.filename);
  createdTarballs.push(tarball);
  botmux(['plugin', 'install', `file:${tarball}`]);
  log('npm/tarball install completed');

  const list = botmux(['plugin', 'list']);
  assertIncludes(list, 'demo-base', 'plugin list');
  assertIncludes(list, 'demo-addon', 'plugin list');
  assertIncludes(list, 'demo-lifecycle', 'plugin list');
  assertIncludes(list, 'demo-conflict', 'plugin list');
  assertIncludes(list, 'demo-packed', 'plugin list');
  log('plugin registry lists all fixture plugins');

  const installRegistry = readJson(join(botmuxHome, 'plugins-registry.json'));
  assertJsonPath(installRegistry, 'plugins.demo-base.source.type', 'local', 'demo-base source type');
  assertJsonPath(installRegistry, 'plugins.demo-addon.source.type', 'local', 'demo-addon source type');
  assertJsonPath(installRegistry, 'plugins.demo-lifecycle.source.type', 'local', 'demo-lifecycle source type');
  assertJsonPath(installRegistry, 'plugins.demo-packed.source.type', 'npm', 'demo-packed source type');
  if (lstatSync(join(botmuxHome, 'plugins', 'demo-base', 'versions', '0.1.0', 'package')).isSymbolicLink()) {
    fail('demo-base copy install unexpectedly used a symlink');
  }
  if (!lstatSync(join(botmuxHome, 'plugins', 'demo-addon', 'versions', '0.1.0', 'package')).isSymbolicLink()) {
    fail('demo-addon link install did not use a symlink');
  }
  if (!lstatSync(join(botmuxHome, 'plugins', 'demo-lifecycle', 'versions', '0.1.0', 'package')).isSymbolicLink()) {
    fail('demo-lifecycle link install did not use a symlink');
  }
  log('install source metadata and copy/link layouts are correct');

  botmux(['plugin', 'enable', 'demo-addon', '--global']);
  botmux(['plugin', 'enable', 'demo-addon', '--bot', 'cli_demo_app']);
  let globalConfig = readJson(join(botmuxHome, 'config.json'));
  let bots = readJson(join(botmuxHome, 'bots.json'));
  if (!globalConfig.plugins?.includes('demo-addon')) fail('global enable did not write config.json');
  if (!bots[0].plugins?.includes('demo-addon')) fail('bot enable did not write bots.json');
  const effective = await import(pathToFileURL(join(botmuxRepo, 'dist', 'core', 'plugins', 'effective.js')).href);
  const enabledEffective = effective.resolveEffectivePluginIds(bots[0], globalConfig);
  if (JSON.stringify(enabledEffective) !== JSON.stringify(['demo-addon'])) {
    fail(`effective plugin ids should dedupe global+bot bindings, got ${JSON.stringify(enabledEffective)}`);
  }
  botmux(['plugin', 'disable', 'demo-addon', '--global']);
  botmux(['plugin', 'disable', 'demo-addon', '--bot', 'cli_demo_app']);
  globalConfig = readJson(join(botmuxHome, 'config.json'));
  bots = readJson(join(botmuxHome, 'bots.json'));
  if (globalConfig.plugins?.includes('demo-addon')) fail('global disable did not remove plugin');
  if (bots[0].plugins?.includes('demo-addon')) fail('bot disable did not remove plugin');
  log('global and per-bot enable/disable writes are correct');

  assertIncludes(botmux(['plugin', 'run', 'base:set-config', 'base-token', 'nested-token', '--plugin', 'demo-base']), 'base-token', 'base config command');
  assertIncludes(botmux(['plugin', 'run', 'base:show-config', '--plugin', 'demo-base']), 'nested-token', 'base show config command');
  assertIncludes(botmux(['plugin', 'run', 'addon:ping', 'hello', '--plugin', 'demo-addon']), 'demo-addon', 'addon command');
  assertIncludes(botmux(['plugin', 'run', 'packed:ping', '--plugin', 'demo-packed']), 'demo-packed ok', 'packed command');
  log('plugin CLI commands and config API work');

  const cliConflict = botmux(['plugin', 'run', 'addon:ping'], { expectFailure: true });
  assertIncludes(cliConflict, '插件 CLI 命令冲突', 'CLI conflict detection');
  log('plugin CLI command conflict detection works');

  writeJson(join(botmuxHome, 'plugins', 'demo-base', 'settings.json'), {
    schemaVersion: 1,
    defaults: { mode: 'default-mode' },
    bots: { 'bot-a': { mode: 'bot-mode' } },
  });
  writeJson(join(botmuxHome, 'plugins', 'demo-addon', 'settings.json'), {
    schemaVersion: 1,
    defaults: { level: 'default-level' },
    bots: { 'bot-a': { level: 'bot-level' } },
  });

  const runtime = await import(pathToFileURL(join(botmuxRepo, 'dist', 'core', 'plugins', 'runtime.js')).href);
  const mcp = await import(pathToFileURL(join(botmuxRepo, 'dist', 'core', 'plugins', 'mcp.js')).href);
  const servers = await runtime.resolvePluginMcpServers({
    pluginIds: ['demo-addon'],
    botId: 'bot-a',
    sessionId: 'session-a',
  });
  const byName = new Map(servers.map(server => [server.name, server]));
  for (const name of ['base-static', 'base-dynamic', 'addon-static', 'addon-dynamic']) {
    if (!byName.has(name)) fail(`missing MCP server ${name}`);
  }
  if (byName.get('base-static').env.BASE_SETTING !== 'bot-mode') fail('settings template did not use per-bot override');
  if (byName.get('base-static').env.BASE_TOKEN !== 'base-token') fail('config template did not read config token');
  if (byName.get('base-static').env.BASE_NESTED !== 'nested-token') fail('config template did not read nested config');
  if (byName.get('addon-static').env.ADDON_SETTING !== 'bot-level') fail('addon settings template did not resolve');
  const mcpConfigPath = mcp.writePluginMcpConfig('session-a', servers);
  const mcpConfig = readJson(mcpConfigPath);
  if (!mcpConfig.mcpServers['addon-dynamic']) fail('MCP config file missing dynamic server');
  const mcpConflict = await runtime.resolvePluginMcpServers({
    pluginIds: ['demo-base', 'demo-conflict'],
    botId: 'bot-a',
    sessionId: 'session-conflict',
  }).then(
    () => '',
    error => error?.message ?? String(error),
  );
  assertIncludes(mcpConflict, 'plugin_mcp_name_conflict:base-static', 'MCP conflict detection');
  log('dependency MCP expansion, static templates, dynamic taps, config output, and conflict detection work');

  const registry = readJson(join(botmuxHome, 'plugins-registry.json'));
  const addon = registry.plugins['demo-addon'];
  if (!addon.manifest.dashboard?.[0]?.entry) fail('dashboard manifest entry missing');
  const addonCurrent = join(botmuxHome, 'plugins', 'demo-addon', 'current');
  if (!existsSync(join(addonCurrent, 'dashboard', 'index.html'))) fail('dashboard entry file missing after install');
  if (!existsSync(join(addonCurrent, 'dashboard', 'app.js'))) fail('dashboard static asset missing after install');
  log('dashboard entry and static assets are installed');

  const skillRegistry = readJson(join(botmuxHome, 'skills', 'registry.json'));
  if (!skillRegistry.skills?.['botmux-demo-addon']) fail('plugin skill was not registered at install time');
  log('install-time skill registration works');

  const serviceStatus = botmux(['plugin', 'service', 'status']);
  assertIncludes(serviceStatus, 'demo-addon: status (stopped) mode=manual', 'manual service status');
  assertIncludes(serviceStatus, `url=${serviceOpenUrl(manualServicePort)}`, 'manual service open url');
  assertIncludes(serviceStatus, 'demo-lifecycle: status (stopped) mode=lifecycle', 'lifecycle service status');
  assertIncludes(serviceStatus, `url=${serviceOpenUrl(lifecycleServicePort)}`, 'lifecycle service open url');
  botmux(['plugin', 'service', 'start', 'demo-addon'], { timeout: 60_000 });
  await waitForHealth(localServiceHealthUrl(manualServicePort));
  const firstServiceHealth = await fetchOk(localServiceHealthUrl(manualServicePort), 'json');
  botmux(['plugin', 'service', 'start', 'demo-addon'], { timeout: 60_000 });
  const secondServiceHealth = await fetchOk(localServiceHealthUrl(manualServicePort), 'json');
  if (secondServiceHealth.pid !== firstServiceHealth.pid) {
    fail(`manual service ensure should be idempotent: ${firstServiceHealth.pid} -> ${secondServiceHealth.pid}`);
  }
  if (!existsSync(join(botmuxHome, 'plugins', 'demo-addon', 'service.json'))) fail('manual service state file missing');
  const onlineServiceStatus = botmux(['plugin', 'service', 'status']);
  assertIncludes(onlineServiceStatus, 'demo-addon: status (online)', 'manual service online status');
  assertIncludes(onlineServiceStatus, `url=${serviceOpenUrl(manualServicePort)}`, 'manual service online open url');
  botmux(['plugin', 'service', 'stop', 'demo-addon'], { timeout: 60_000 });
  const stoppedServiceStatus = botmux(['plugin', 'service', 'status']);
  assertIncludes(stoppedServiceStatus, 'demo-addon: status (stopped)', 'manual service stopped status');
  botmux(['plugin', 'service', 'start', 'demo-lifecycle'], { timeout: 60_000 });
  await waitForHealth(localServiceHealthUrl(lifecycleServicePort));
  const firstLifecycleHealth = await fetchOk(localServiceHealthUrl(lifecycleServicePort), 'json');
  botmux(['plugin', 'service', 'start', 'demo-lifecycle'], { timeout: 60_000 });
  const secondLifecycleHealth = await fetchOk(localServiceHealthUrl(lifecycleServicePort), 'json');
  if (secondLifecycleHealth.pid !== firstLifecycleHealth.pid) {
    fail(`lifecycle service ensure should be idempotent: ${firstLifecycleHealth.pid} -> ${secondLifecycleHealth.pid}`);
  }
  if (!existsSync(join(botmuxHome, 'plugins', 'demo-lifecycle', 'service.json'))) fail('lifecycle service state file missing');
  botmux(['plugin', 'service', 'stop', 'demo-lifecycle'], { timeout: 60_000 });
  log('manual and lifecycle service status/start/stop work, and start ensure is idempotent');

  writeJson(join(botmuxHome, 'bots.json'), []);
  botmux(['start'], { timeout: 120_000 });
  await waitForHealth(localServiceHealthUrl(lifecycleServicePort));
  const afterBotmuxStartStatus = botmux(['plugin', 'service', 'status']);
  assertIncludes(afterBotmuxStartStatus, 'demo-addon: status (stopped)', 'default botmux start preserves stopped manual service');
  assertIncludes(afterBotmuxStartStatus, 'demo-lifecycle: status (online)', 'default botmux start starts lifecycle service');
  await waitForFile(join(botmuxHome, '.dashboard-secret'), 'dashboard secret');
  await waitForFile(join(botmuxHome, '.dashboard-port'), 'dashboard port file');
  const dashboardUrl = botmux(['dashboard'], { timeout: 60_000 }).split(/\s+/).find(part => part.startsWith('http'));
  if (!dashboardUrl) fail('botmux dashboard did not return a URL');
  const dashboardApi = dashboardRequest(dashboardUrl, '/api/plugins/dashboard');
  const dashboardPayload = await fetchOk(dashboardApi.href, 'json', dashboardApi.init);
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
  let pluginManagement = await fetchDashboardJson(dashboardUrl, '/api/plugins');
  const managedAddon = () => pluginManagement.plugins?.find(plugin => plugin.id === 'demo-addon');
  const managedLifecycle = () => pluginManagement.plugins?.find(plugin => plugin.id === 'demo-lifecycle');
  if (!managedAddon()) fail(`plugin management API did not list demo-addon: ${JSON.stringify(pluginManagement)}`);
  if (!managedLifecycle()) fail(`plugin management API did not list demo-lifecycle: ${JSON.stringify(pluginManagement)}`);
  if (!pluginManagement.bots?.some(bot => bot.larkAppId === 'cli_demo_app')) {
    fail(`plugin management API did not list bots.json bot: ${JSON.stringify(pluginManagement)}`);
  }
  const manualReport = managedAddon()?.serviceReport;
  const lifecycleReport = managedLifecycle()?.serviceReport;
  if (!manualReport || manualReport.status !== 'stopped') {
    fail(`plugin management API did not report stopped manual service before dashboard start: ${JSON.stringify(pluginManagement)}`);
  }
  if (!lifecycleReport || lifecycleReport.status !== 'online') {
    fail(`plugin management API did not report online lifecycle service after botmux start: ${JSON.stringify(pluginManagement)}`);
  }
  if (manualReport.openUrl !== serviceOpenUrl(manualServicePort) || manualReport.healthUrl !== serviceHealthUrl(manualServicePort)) {
    fail(`plugin management API did not report manual service URLs: ${JSON.stringify(pluginManagement)}`);
  }
  if (lifecycleReport.openUrl !== serviceOpenUrl(lifecycleServicePort) || lifecycleReport.healthUrl !== serviceHealthUrl(lifecycleServicePort)) {
    fail(`plugin management API did not report lifecycle service URLs: ${JSON.stringify(pluginManagement)}`);
  }
  pluginManagement = await fetchDashboardJson(dashboardUrl, '/api/plugins/demo-addon/global', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ enabled: true }),
  });
  if (!managedAddon()?.enabledGlobal) fail('dashboard global toggle did not enable demo-addon');
  pluginManagement = await fetchDashboardJson(dashboardUrl, '/api/plugins/demo-addon/bots/cli_demo_app', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ enabled: true }),
  });
  if (!managedAddon()?.enabledBots?.includes('cli_demo_app')) fail('dashboard bot toggle did not enable demo-addon');
  pluginManagement = await fetchDashboardJson(dashboardUrl, '/api/plugins/demo-addon/bots/cli_demo_app', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ enabled: false }),
  });
  if (managedAddon()?.enabledBots?.includes('cli_demo_app')) fail('dashboard bot toggle did not disable demo-addon');
  pluginManagement = await fetchDashboardJson(dashboardUrl, '/api/plugins/demo-addon/global', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ enabled: false }),
  });
  if (managedAddon()?.enabledGlobal) fail('dashboard global toggle did not disable demo-addon');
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
    fail(`dashboard service stop did not stop lifecycle service: ${JSON.stringify(pluginManagement)}`);
  }
  pluginManagement = await fetchDashboardJson(dashboardUrl, '/api/plugins/demo-lifecycle/services/start', { method: 'POST' });
  await waitForHealth(localServiceHealthUrl(lifecycleServicePort));
  if (managedLifecycle()?.serviceReport?.status !== 'online') {
    fail(`dashboard service start did not start lifecycle service: ${JSON.stringify(pluginManagement)}`);
  }
  writeJson(join(botmuxHome, 'bots.json'), []);
  log('dashboard plugin management API lists plugins, toggles bindings, and controls manual/lifecycle services');
  const dashboardAsset = dashboardRequest(dashboardUrl, '/plugins/demo-addon/dashboard/index.html');
  const dashboardHtml = await fetchOk(dashboardAsset.href, 'text', dashboardAsset.init);
  assertIncludes(dashboardHtml, 'Demo Addon', 'dashboard static HTML');
  const manualBeforeDefaultRestart = await fetchOk(localServiceHealthUrl(manualServicePort), 'json');
  const lifecycleBeforeDefaultRestart = await fetchOk(localServiceHealthUrl(lifecycleServicePort), 'json');
  botmux(['restart'], { timeout: 120_000 });
  await waitForHealth(localServiceHealthUrl(manualServicePort));
  await waitForHealth(localServiceHealthUrl(lifecycleServicePort));
  const manualAfterDefaultRestart = await fetchOk(localServiceHealthUrl(manualServicePort), 'json');
  const lifecycleAfterDefaultRestart = await fetchOk(localServiceHealthUrl(lifecycleServicePort), 'json');
  if (manualAfterDefaultRestart.pid !== manualBeforeDefaultRestart.pid) {
    fail(`default botmux restart should not restart manual plugin service: ${manualBeforeDefaultRestart.pid} -> ${manualAfterDefaultRestart.pid}`);
  }
  if (lifecycleAfterDefaultRestart.pid !== lifecycleBeforeDefaultRestart.pid) {
    fail(`default botmux restart should not restart lifecycle plugin service without --with-plugin: ${lifecycleBeforeDefaultRestart.pid} -> ${lifecycleAfterDefaultRestart.pid}`);
  }
  botmux(['restart', '--with-plugin'], { timeout: 120_000 });
  await waitForHealth(localServiceHealthUrl(manualServicePort));
  await waitForHealth(localServiceHealthUrl(lifecycleServicePort));
  const manualAfterServiceRestart = await fetchOk(localServiceHealthUrl(manualServicePort), 'json');
  const lifecycleAfterServiceRestart = await fetchOk(localServiceHealthUrl(lifecycleServicePort), 'json');
  if (manualAfterServiceRestart.pid !== manualAfterDefaultRestart.pid) {
    fail(`botmux restart --with-plugin should not restart manual plugin service: ${manualAfterDefaultRestart.pid} -> ${manualAfterServiceRestart.pid}`);
  }
  if (lifecycleAfterServiceRestart.pid === lifecycleAfterDefaultRestart.pid) {
    fail(`botmux restart --with-plugin should restart lifecycle plugin service: pid stayed ${lifecycleAfterServiceRestart.pid}`);
  }
  botmux(['stop'], { timeout: 120_000 });
  const afterDefaultStopStatus = botmux(['plugin', 'service', 'status']);
  assertIncludes(afterDefaultStopStatus, 'demo-addon: status (online)', 'manual service preserved after default botmux stop');
  assertIncludes(afterDefaultStopStatus, 'demo-lifecycle: status (online)', 'lifecycle service preserved after default botmux stop');
  botmux(['stop', '--with-plugin'], { timeout: 120_000 });
  const afterWithPluginStopStatus = botmux(['plugin', 'service', 'status']);
  assertIncludes(afterWithPluginStopStatus, 'demo-addon: status (online)', 'manual service preserved after botmux stop --with-plugin');
  assertIncludes(afterWithPluginStopStatus, 'demo-lifecycle: status (stopped)', 'lifecycle service stopped after botmux stop --with-plugin');
  botmux(['start'], { timeout: 120_000 });
  await waitForHealth(localServiceHealthUrl(lifecycleServicePort));
  const afterFinalStartStatus = botmux(['plugin', 'service', 'status']);
  assertIncludes(afterFinalStartStatus, 'demo-addon: status (online)', 'manual service still online after botmux start');
  assertIncludes(afterFinalStartStatus, 'demo-lifecycle: status (online)', 'lifecycle service started after botmux start');
  log('manual services stay manual, lifecycle services follow botmux start and --with-plugin stop/restart, and dashboard HTTP routes work');

  const blocked = botmux(['plugin', 'uninstall', 'demo-base'], { expectFailure: true });
  assertIncludes(blocked, '仍被这些插件依赖', 'dependency uninstall guard');
  log('dependency guard blocks uninstalling a required plugin');

  botmux(['plugin', 'uninstall', 'demo-conflict', '--force'], { timeout: 60_000 });
  botmux(['plugin', 'uninstall', 'demo-addon', '--force'], { timeout: 60_000 });
  botmux(['plugin', 'uninstall', 'demo-lifecycle', '--force'], { timeout: 60_000 });
  botmux(['plugin', 'uninstall', 'demo-base', '--force'], { timeout: 60_000 });
  botmux(['plugin', 'uninstall', 'demo-packed', '--force'], { timeout: 60_000 });
  const finalRegistry = readJson(join(botmuxHome, 'plugins-registry.json'));
  if (Object.keys(finalRegistry.plugins ?? {}).length !== 0) fail('registry not empty after uninstall');
  const finalSkillRegistry = existsSync(join(botmuxHome, 'skills', 'registry.json'))
    ? readJson(join(botmuxHome, 'skills', 'registry.json'))
    : { skills: {} };
  if (finalSkillRegistry.skills?.['botmux-demo-addon']) fail('plugin skill was not removed on uninstall');
  log('uninstall removes registry entries, plugin homes, bindings, service state, and skills');

  console.log('\nCONFORMANCE_OK');
  console.log(`steps=${steps.length}`);
}

try {
  await main();
} finally {
  await cleanup();
}
