# botmux-plugin-demo

This repository is the conformance fixture and plugin-owned E2E suite for the
current botmux plugin system. It is intentionally multi-package so the E2E test
can exercise copy install, link install, npm/tarball install, dependencies,
dist-only fixed directory contributions, Dashboard pinning, service lifecycle, and
uninstall cleanup.

## Packages

- `packages/demo-base`
  - local copy install fixture
  - plugin dependency target
  - CLI surface and config API
  - single MCP declaration with a plugin-relative executable path
  - protocol-compliant MCP initialize and tools/list responses
- `packages/demo-addon`
  - local link install fixture
  - depends on `demo-base`
  - fixed `dist/cli/index.js`, `dist/dashboard/index.js`, and `dist/service/index.js` entries
  - session-scoped Skill contribution from `dist/skills/` without writing the user Skill Registry
  - React Dashboard entry and sidebar Pin coverage
  - auto host service via `service.mode` + `service/index.js`
  - single MCP from `dist/mcp/index.json` with a real stdio handshake
- `packages/demo-lifecycle`
  - local link install fixture for lifecycle host services
  - service-only package using `dist/service/index.js`
- `packages/demo-packed`
  - npm/tarball install fixture with a real `postinstall` marker
- `packages/demo-conflict`
  - CLI command conflict fixture
- `packages/demo-invalid`
  - invalid manifest fixture used to verify installer rejection

## Install The Published Demos

`demo-addon` declares `demo-base` as a plugin dependency, so install and enable
the base plugin first:

```bash
botmux plugin install demo-base
botmux plugin install demo-addon
botmux plugin enable demo-base
botmux plugin enable demo-addon
```

The short ids resolve to `@botmux-ai/plugin-demo-base` and
`@botmux-ai/plugin-demo-addon` on npm.

## E2E

The plugin E2E lives under `e2e/`, next to the fixture plugins it validates.
Build botmux first, then run:

```bash
cd /root/claude-workspace/botmux
pnpm build

cd /root/claude-workspace/botmux-plugin-demo
npm run e2e -- --botmux-repo /root/claude-workspace/botmux
```

`npm run conformance` is kept as a compatibility alias for the same E2E entry.
The test uses an isolated temporary `HOME`, installs one stable Botmux Gateway
entry, and completes real stdio plus Streamable HTTP MCP handshakes and Tool
calls. It verifies that restarting the same CLI session generation refreshes
both Skills and MCPs from current plugin bindings, while plugin Skills remain
outside the user Skill Registry. It also migrates legacy per-plugin MCP
sections, exercises Dashboard controls and PM2 services, and cleans all plugin
state on uninstall. Every successful install asserts that the npm package root
is discarded and only the self-contained `dist/` runtime remains.

Worker/daemon runtime hooks and the legacy `apply()` router are intentionally
absent from this fixture. They are phase-two protocol work, not part of the
current conformance surface.
