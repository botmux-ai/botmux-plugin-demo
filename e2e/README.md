# Plugin E2E

`plugin-system.e2e.mjs` is owned by the demo plugin repository rather than the
botmux core repository. The botmux repo supplies the CLI/runtime under test; this
directory supplies the plugin fixture and the E2E assertions for plugin behavior.

Run it from the repository root:

```bash
npm run e2e -- --botmux-repo /root/claude-workspace/botmux
```

Covered behavior:

- local copy, local link, and npm/tarball installs
- invalid manifest rejection
- install source metadata and copy/link filesystem layout
- plugin list, global enable/disable, per-bot enable/disable, and effective set dedupe
- plugin CLI commands and plugin config API
- CLI command conflict detection
- dependency MCP expansion, static MCP templates, dynamic worker MCP taps, MCP conflict detection, and MCP config file output
- dashboard entry/static asset installation, authenticated dashboard HTTP routes, and dashboard plugin management API
- install-time skill registration and uninstall cleanup
- manual/lifecycle service status, `applyService` start/stop/status, idempotent direct service start/stop, default stop/restart preservation, explicit `--with-plugin`, and `botmux start/stop` service lifecycle
- plugin dependency uninstall guard
