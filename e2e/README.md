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
- plugin list, global enable/disable, and per-bot enable/disable
- plugin CLI commands and plugin config API
- static MCP templates, dynamic worker MCP taps, and MCP config file output
- dashboard entry/static asset installation
- install-time skill registration and uninstall cleanup
- external/managed service status, start, and stop
- plugin dependency uninstall guard
