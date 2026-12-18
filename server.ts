// server.ts
import { HOSTNAME, PORTS, printStartupBanner } from "./config";
import { getCachedModels, refreshModels } from "./models";
import type { WsData } from "./monitor";
import { createFetchHandler } from "./routes";
import { wsHandler } from "./ws";

await refreshModels();

for (const port of PORTS) {
  Bun.serve<WsData>({
    port,
    hostname: HOSTNAME,
    fetch: createFetchHandler(port),
    websocket: wsHandler,
  });
}

printStartupBanner(getCachedModels().length);