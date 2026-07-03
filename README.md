# botmux-plugin-demo

Demo plugin for validating the botmux plugin system.

It covers:

- manifest validation
- `apply(api, ctx)` surface routing
- plugin CLI commands through `botmux plugin run`
- static and dynamic MCP declarations
- dashboard iframe/static asset mounting
- managed host service lifecycle
- install-time skill registration

Local validation:

```bash
botmux plugin install /path/to/botmux-plugin-demo --link
botmux plugin run demo:ping world --plugin demo
botmux plugin service start demo
curl http://127.0.0.1:9355/health
botmux plugin service stop demo
botmux plugin uninstall demo --force
```
