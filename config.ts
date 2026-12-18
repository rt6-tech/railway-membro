// config.ts
import os from "node:os";

export const CONN_URL = "https://www.freeai.com/api/v1";
export const ENV_CONNECTION_KEY =
  Bun.env.CONNECTION_KEY_FREEAI || Bun.env.ENV_CONNECTION_KEY || "";

export const STREAM_PREVIEW_LIMIT = 200;
export const DEFAULT_MODEL = "auto/coding:free";

// Uses Railway's single PORT if set; otherwise runs locally on 8080 & 8090
export const PORTS: number[] = Bun.env.PORT
  ? [Number(Bun.env.PORT)]
  : [8080, 8090];

export const HOSTNAME = Bun.env.PORT ? "0.0.0.0" : "127.0.0.1";

export const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
};

export const STATIC_FILE_MAP: Record<string, string> = {
  "/": "./prime.html",
  "/extra.html": "./extras.html",
};

export function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", ...CORS_HEADERS },
  });
}

export function getServerLocation() {
  const nets = os.networkInterfaces();
  const lanIps: string[] = [];

  for (const name of Object.keys(nets)) {
    for (const net of nets[name] ?? []) {
      if (net.family === "IPv4" && !net.internal) {
        lanIps.push(net.address);
      }
    }
  }

  return {
    hostname: os.hostname(),
    cwd: process.cwd(),
    pid: process.pid,
    platform: `${os.platform()} ${os.arch()}`,
    ports: PORTS,
    urls: PORTS.map((p) => `http://${HOSTNAME}:${p}`),
    lan_urls: lanIps.flatMap((ip) => PORTS.map((p) => `http://${ip}:${p}`)),
  };
}

export function printStartupBanner(modelsCount: number): void {
  const loc = getServerLocation();
  console.log("========================================");
  console.log(" FreeAI <-> Gemmi Server Started");
  console.log("----------------------------------------");
  console.log(` Hostname : ${loc.hostname}`);
  console.log(` Platform : ${loc.platform}`);
  console.log(` PID      : ${loc.pid}`);
  console.log(` Directory: ${loc.cwd}`);
  console.log(` Bind     : ${loc.urls.join("  |  ")}`);
  if (loc.lan_urls.length > 0) {
    console.log(` LAN      : ${loc.lan_urls.join("  |  ")}`);
  }
  console.log(` Models   : ${modelsCount} loaded`);
  console.log("========================================");
}