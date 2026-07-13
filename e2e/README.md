# Plugin E2E

`plugin-system.e2e.mjs` is owned by the demo plugin repository rather than the
botmux core repository. The botmux repo supplies the CLI/runtime under test; this
directory supplies the plugin fixture and the E2E assertions for plugin behavior.

Run it from the repository root:

```bash
npm run e2e -- --botmux-repo /root/claude-workspace/botmux
```

Covered behavior:

- local copy, local link, and npm/tarball installs, including a real postinstall lifecycle script
- invalid manifest, package version, missing `dist/`, and MCP path/template rejection
- install source metadata and dist-only copy/link filesystem layout
- plugin list and global enable/disable
- plugin CLI commands and plugin config API
- CLI command conflict detection
- one stable CLI Gateway entry, stdio and Streamable HTTP downstream MCPs, Tool aggregation/routing, collision aliases, failure isolation, and legacy config migration
- React dashboard entry installation, authenticated dashboard HTTP routes, plugin Pin persistence, and dashboard plugin management API
- plugin-owned Skill isolation, per-CLI-generation manifest refresh, same-session restart semantics, and user Registry non-interference
- manual/auto service status, `service/index.js` start/stop/status, idempotent direct service start/stop, default stop/restart preservation, explicit `--with-plugin`, and `botmux start/stop` service lifecycle
- plugin dependency uninstall guard

Runtime worker/daemon hooks are reserved for the phase-two plugin host and are
not part of this MVP E2E suite.
