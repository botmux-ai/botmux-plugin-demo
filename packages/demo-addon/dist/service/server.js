// shared/service.ts
import { createServer } from "node:http";
function startDemoService({ port, body }) {
  const startedAt = new Date().toISOString();
  const server = createServer((req, res) => {
    if (req.url === "/health") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, pid: process.pid, startedAt }));
      return;
    }
    res.writeHead(200, { "content-type": "text/plain" });
    res.end(body);
  });
  server.listen(port, "0.0.0.0");
  function shutdown() {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1000).unref();
  }
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

// packages/demo-addon/src/service/server.ts
if (process.argv.includes("--check"))
  process.exit(0);
function argValue(flag) {
  const index = process.argv.indexOf(flag);
  return index >= 0 ? process.argv[index + 1] : undefined;
}
var port = Number(argValue("--port") ?? process.env.PORT ?? 9356);
startDemoService({ port, body: `botmux demo addon service
` });
