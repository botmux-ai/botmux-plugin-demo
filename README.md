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

## Development

The repository uses Bun 1.5.0 and TypeScript. Each plugin has readable sources in
`src/`; JSON contribution declarations and Skills live in `assets/`. The shared
`scripts/build.ts` discovers package entries, bundles them with `Bun.build`, and
recreates the published `dist/` layout. `demo-invalid` deliberately has no runtime
entry and retains a legacy `botmux.main` field. Its deliberately invalid
`service.mode` drives the installer rejection assertion; unconsumed fields such as
`main` remain compatible with current Core.

```bash
bun install --frozen-lockfile
bun check
bun run build
bun test
```

The `dist/` directories are tracked release artifacts, not ignored scratch output.
Re-run `bun run build` after changing sources. CI runs this build plus native
runtime tests, checks that tracked artifacts do not drift, and runs the complete
conformance suite against a fresh Core `master` build. Root installs use the public npm
registry and skip lifecycle scripts (`bunfig.toml`) so the packed fixture cannot
gain a stale source-tree marker; the E2E explicitly tests its real postinstall.
Generated modules target native
Node ESM because the current Core host invokes CLI/service modules, MCP servers,
built-in supervisor services, and the packed postinstall through Node or an
executable Node shebang. Building with Bun does not make Bun a runtime dependency of an installed
plugin.

## E2E

The plugin E2E lives under `e2e/`, next to the fixture plugins it validates.
Build botmux first, then run the TypeScript suite with Bun:

```bash
cd /path/to/botmux
bun run build

cd /path/to/botmux-plugin-demo
bun run e2e -- --botmux-repo /path/to/botmux
```

`BOTMUX_REPO=/path/to/botmux` can be used instead of `--botmux-repo`.
`bun run conformance` is the Bun-host leg. `bun run conformance:node` runs the
same complete suite with the Core CLI, in-process Gateway host and services on
Node 22 (using its native TypeScript stripping). CI runs both host legs in
parallel against fresh Core builds.
The test uses an isolated temporary `HOME`, installs one stable Botmux Gateway
entry, and completes real stdio plus Streamable HTTP MCP handshakes and Tool
calls. It verifies that restarting the same CLI session generation refreshes
both Skills and MCPs from current plugin bindings, while plugin Skills remain
outside the user Skill Registry. It also migrates legacy per-plugin MCP
sections, exercises Dashboard controls and built-in supervisor services, and
cleans all plugin state on uninstall. Every successful install asserts that the npm package root
is discarded and only the self-contained `dist/` runtime remains. The tarball
case intentionally retains `npm pack` and a Node postinstall because those are
part of the install compatibility contract.

Worker/daemon runtime hooks and the legacy `apply()` router are intentionally
absent from this fixture. They are phase-two protocol work, not part of the
current conformance surface.
