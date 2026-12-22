# Plugin E2E

`plugin-system.e2e.ts` is owned by the demo plugin repository rather than the
botmux core repository. The botmux repo supplies the CLI/runtime under test; this
directory supplies the plugin fixture and the E2E assertions for plugin behavior.
Bun runs the TypeScript suite directly; the Streamable HTTP fixture is
`fixtures/http-mcp-server.ts`.

Run it from the repository root:

```bash
bun run e2e -- --botmux-repo /path/to/botmux
```

You can instead set `BOTMUX_REPO=/path/to/botmux`. The Core repository must have
been built with `bun run build` first. The suite re-execs with an isolated
`HOME`, private daemon IPC range, scrubbed configuration/session overrides, and
built-in supervisor state. It never uses the developer's normal botmux state,
and its `finally` cleanup stops the isolated fleet and plugin services before
removing that home.

Covered behavior:

- local copy, local link, and npm/tarball installs, including a real postinstall lifecycle script
- invalid manifest, package version, missing `dist/`, and MCP path/template rejection
- install source metadata and dist-only copy/link filesystem layout
- plugin list and global enable/disable
- plugin CLI commands and plugin config API
- CLI command conflict detection
- one stable CLI Gateway entry, trusted worker-side host plus authenticated stdio relay, stdio and Streamable HTTP downstream MCPs, Tool aggregation/routing, collision aliases, failure isolation, and legacy config migration
- React dashboard entry installation, authenticated dashboard HTTP routes, plugin Pin persistence, and dashboard plugin management API
- plugin-owned Skill isolation, per-CLI-generation manifest refresh, same-session restart semantics, and user Registry non-interference
- manual/auto service status, `service/index.js` start/stop/status, idempotent direct service start/stop, default stop/restart preservation, explicit `--with-plugin`, `botmux start/stop` service lifecycle, and mandatory service shutdown before uninstall
- plugin dependency uninstall guard

Runtime worker/daemon hooks are reserved for the phase-two plugin host and are
not part of this MVP E2E suite.
