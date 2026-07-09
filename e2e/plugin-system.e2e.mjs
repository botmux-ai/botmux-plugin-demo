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
  assertIncludes(invalid, 'deprecated_botmux_main_field', 'invalid manifest rejection');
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

  botmux(['plugin', 'enable', 'demo-base']);
  botmux(['plugin', 'enable', 'demo-addon']);
  botmux(['plugin', 'enable', 'demo-packed']);
  let globalConfig = readJson(join(botmuxHome, 'config.json'));
  let enabledPlugins = new Set(globalConfig.plugins ?? []);
  if (!enabledPlugins.has('demo-base') || !enabledPlugins.has('demo-addon') || !enabledPlugins.has('demo-packed')) {
    fail(`global enable did not write config.json: ${JSON.stringify(globalConfig)}`);
  }
  const baseMaterialized = readJson(join(botmuxHome, 'plugins', 'demo-base', 'materialized.json'));
  const addonMaterialized = readJson(join(botmuxHome, 'plugins', 'demo-addon', 'materialized.json'));
  if (!baseMaterialized.mcp?.some(entry => entry.name === 'base-static')) fail('demo-base MCP was not materialized');
  if (!baseMaterialized.cli?.some(entry => entry.name === 'base:set-config')) fail('demo-base CLI commands were not materialized');
  if (!addonMaterialized.skills?.some(entry => entry.name === 'botmux-demo-addon')) fail('demo-addon skill was not materialized');
  if (!addonMaterialized.mcp?.some(entry => entry.name === 'addon-static')) fail('demo-addon MCP was not materialized');
  if (!addonMaterialized.dashboard?.some(entry => entry.id === 'demo-addon')) fail('demo-addon dashboard was not materialized');
  if (!addonMaterialized.service?.some(entry => entry.name === 'demo-addon')) fail('demo-addon service was not materialized');
  let skillRegistry = readJson(join(botmuxHome, 'skills', 'registry.json'));
  if (!skillRegistry.skills?.['botmux-demo-addon']) fail('plugin skill was not registered on enable');
  const codexConfigPath = join(tempHome, '.codex', 'config.toml');
  let codexConfig = readFileSync(codexConfigPath, 'utf-8');
  assertIncludes(codexConfig, '# >>> botmux plugin demo-base', 'codex MCP managed block for demo-base');
  assertIncludes(codexConfig, '[mcp_servers."base-static"]', 'codex MCP server for demo-base');
  assertIncludes(codexConfig, '# >>> botmux plugin demo-addon', 'codex MCP managed block for demo-addon');
  assertIncludes(codexConfig, '[mcp_servers."addon-static"]', 'codex MCP server for demo-addon');

  botmux(['plugin', 'disable', 'demo-addon']);
  globalConfig = readJson(join(botmuxHome, 'config.json'));
  if (globalConfig.plugins?.includes('demo-addon')) fail('global disable did not remove plugin from config.json');
  if (existsSync(join(botmuxHome, 'plugins', 'demo-addon', 'materialized.json'))) {
    fail('global disable did not remove materialized.json');
  }
  skillRegistry = existsSync(join(botmuxHome, 'skills', 'registry.json'))
    ? readJson(join(botmuxHome, 'skills', 'registry.json'))
    : { skills: {} };
  if (skillRegistry.skills?.['botmux-demo-addon']) fail('global disable did not remove plugin skill');
  codexConfig = existsSync(codexConfigPath) ? readFileSync(codexConfigPath, 'utf-8') : '';
  if (codexConfig.includes('# >>> botmux plugin demo-addon')) fail('global disable did not remove codex MCP block');
  botmux(['plugin', 'enable', 'demo-addon']);
  log('global enable/disable materializes and cleans skills, MCP, CLI, dashboard, and service metadata');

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
  const addonCurrent = join(botmuxHome, 'plugins', 'demo-addon', 'current');
  if (!existsSync(join(addonCurrent, 'dashboard', 'index.js'))) fail('dashboard React entry file missing after install');
  if (!existsSync(join(addonCurrent, 'dashboard', 'index.html'))) fail('dashboard entry file missing after install');
  if (!existsSync(join(addonCurrent, 'dashboard', 'app.js'))) fail('dashboard static asset missing after install');
  log('dashboard entry and static assets are installed');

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
  pluginManagement = await fetchDashboardJson(dashboardUrl, '/api/plugins/demo-addon/global', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ enabled: true }),
  });
  if (!managedAddon()?.enabledGlobal) fail('dashboard global toggle did not enable demo-addon');
  pluginManagement = await fetchDashboardJson(dashboardUrl, '/api/plugins/demo-addon/global', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ enabled: false }),
  });
  if (managedAddon()?.enabledGlobal) fail('dashboard global toggle did not disable demo-addon');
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
  log('dashboard plugin management API lists plugins, toggles global binding, and controls services');
  const dashboardAsset = dashboardRequest(dashboardUrl, '/plugins/demo-addon/dashboard/index.html');
  const dashboardHtml = await fetchOk(dashboardAsset.href, 'text', dashboardAsset.init);
  assertIncludes(dashboardHtml, 'Demo Addon', 'dashboard static HTML');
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
  log('auto services follow botmux start and --with-plugin stop/restart, manual services stay manual, and dashboard HTTP routes work');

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
