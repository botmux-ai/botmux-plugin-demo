# botmux-plugin-demo

This repository is the conformance fixture and plugin-owned E2E suite for the
current botmux plugin system. It is intentionally multi-package so the E2E test
can exercise copy install, link install, npm/tarball install, dependencies,
static declarations, runtime `apply(api, ctx)`, service lifecycle, and uninstall
cleanup.

## Packages

- `packages/demo-base`
  - local copy install fixture
  - plugin dependency target
  - CLI surface and config API
  - static MCP templates using session, bot, settings, and config variables
  - dynamic worker MCP tap
- `packages/demo-addon`
  - local link install fixture
  - depends on `demo-base`
  - CLI, worker, and dashboard surfaces routed by a generated map
  - install-time skill registration
  - dashboard iframe entry with static assets
  - manual host service via `service.mode` + `applyService`
  - static and dynamic MCP declarations
- `packages/demo-lifecycle`
  - local link install fixture for lifecycle host services
  - service-only package using `applyService`
- `packages/demo-packed`
  - npm/tarball install fixture
- `packages/demo-conflict`
  - CLI command and MCP name conflict fixture
- `packages/demo-invalid`
  - invalid manifest fixture used to verify installer rejection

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
The test uses an isolated temporary `HOME`, starts plugin services through their
`applyService` controllers, and stops them before exit.
