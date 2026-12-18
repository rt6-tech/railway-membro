// server.ts
import os from "node:os";
import type { ServerWebSocket } from "bun";
import { askFreeAI, generateUlid, type CoupledMessage } from "./main";

const PORTS = [8080, 8090];
const CONN_URL = "https://www.freeai.com/api/v1";
const ENV_CONNECTION_KEY =
  Bun.env.CONNECTION_KEY_FREEAI || Bun.env.ENV_CONNECTION_KEY;

const STREAM_PREVIEW_LIMIT = 200;

type WsData = {
  kind: "chat" | "monitor";
  clientId: string;
  port: number;
  modelId?: string;
};

type GemmiModel = {
  id: string;
  name: string;
  display_name: string;
  allowed: boolean;
  capabilities: string[];
};

type ClientInfo = {
  client_id: string;
  kind: "chat" | "monitor" | "http";
  port: number;
  connected_at: number;
  last_chat_id: string | null;
};

type SessionRecord = {
  chat_id: string;
  client_id: string;
  model_id: string;
  query: string;
  response_stream_preview: string; // rolling last 200 chars
  response_total_chars: number;
  active: boolean;
  messages: CoupledMessage[];
  updated_at: number;
};

// Shared in-memory state across both ports (8080 & 8090)
const sessions = new Map<string, SessionRecord>();
const connectedClients = new Map<string, ClientInfo>();
const monitorClients = new Set<ServerWebSocket<WsData>>();

// Model cache (starts with fallback, populated from FreeAI /models)
let cachedModels: GemmiModel[] = [
  {
    id: "auto/coding:free",
    name: "auto/coding:free",
    display_name: "FreeAI Auto Coding",
    allowed: true,
    capabilities: ["text", "coding"],
  },
];

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
};

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", ...CORS_HEADERS },
  });
}

function getServerLocation() {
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
    urls: PORTS.map((p) => `http://127.0.0.1:${p}`),
    lan_urls: lanIps.flatMap((ip) => PORTS.map((p) => `http://${ip}:${p}`)),
  };
}

function getTail200(text: string): string {
  if (text.length <= STREAM_PREVIEW_LIMIT) return text;
  return text.slice(-STREAM_PREVIEW_LIMIT);
}

function getActiveCount(): number {
  let count = 0;
  for (const s of sessions.values()) {
    if (s.active) count++;
  }
  return count;
}

function logMonitorEvent(
  event: string,
  details: {
    clientId?: string;
    port?: number;
    query?: string;
    response?: string;
  } = {}
): void {
  const ts = new Date().toLocaleTimeString();
  const lines = [
    `[${ts}] ${event} | clients: ${connectedClients.size} | active: ${getActiveCount()}`,
  ];
  if (details.clientId) {
    lines.push(
      `  client_id: ${details.clientId}${details.port ? ` (port ${details.port})` : ""}`
    );
  }
  if (details.query !== undefined) {
    lines.push(`  query    : ${details.query}`);
  }
  if (details.response !== undefined) {
    const tail = getTail200(details.response).replace(/\s+/g, " ");
    lines.push(`  response : ${tail}`);
  }
  console.log(lines.join("\n"));
}

function buildMonitorSnapshot(activeOnly = false) {
  const sessionList = Array.from(sessions.values())
    .filter((s) => (activeOnly ? s.active : true))
    .map((s) => ({
      chat_id: s.chat_id,
      client_id: s.client_id,
      model_id: s.model_id,
      active: s.active,
      query: s.query,
      response_stream: s.response_stream_preview,
      response_total_chars: s.response_total_chars,
      updated_at: s.updated_at,
    }));

  return {
    server: getServerLocation(),
    connected_clients_count: connectedClients.size,
    connected_clients: Array.from(connectedClients.values()),
    active_queries: getActiveCount(),
    sessions: sessionList,
  };
}

function broadcastTelemetry(): void {
  const payload = JSON.stringify(buildMonitorSnapshot(false));
  for (const ws of monitorClients) {
    ws.send(payload);
  }
}

async function refreshModelsFromFreeAI(): Promise<GemmiModel[]> {
  try {
    const res = await fetch(`${CONN_URL}/models`, {
      headers: {
        Authorization: `Bearer ${ENV_CONNECTION_KEY}`,
      },
    });
    if (!res.ok) return cachedModels;

    const payload = (await res.json()) as {
      data?: Array<{ id: string; owned_by?: string; name?: string }>;
    };

    if (Array.isArray(payload.data) && payload.data.length > 0) {
      cachedModels = payload.data.map((m) => {
        const lowerId = m.id.toLowerCase();
        const caps = ["text"];
        if (lowerId.includes("code") || lowerId.includes("coding")) caps.push("coding");
        if (lowerId.includes("vision") || lowerId.includes("image")) caps.push("image");
        if (lowerId.includes("multi")) caps.push("multi");

        return {
          id: m.id,
          name: m.id,
          display_name: m.name || m.id,
          allowed: true,
          capabilities: caps,
        };
      });
    }
  } catch (err) {
    console.warn("Could not fetch FreeAI /models, keeping cache:", err);
  }
  return cachedModels;
}

function filterModelsByPath(path: string, models: GemmiModel[]): GemmiModel[] {
  if (path === "/models/allowed") return models.filter((m) => m.allowed);
  if (path === "/models/image") return models.filter((m) => m.capabilities.includes("image"));
  if (path === "/models/multi") return models.filter((m) => m.capabilities.length > 1);
  if (path === "/models/text") return models.filter((m) => m.capabilities.includes("text"));
  return models; // /models/all
}

// Initial model fetch at startup
await refreshModelsFromFreeAI();

function createFetchHandler(port: number) {
  return async (req: Request, server: ReturnType<typeof Bun.serve<WsData>>) => {
    const url = new URL(req.url);
    const path = url.pathname;

    if (req.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    // --- WebSocket upgrades ---
    if (path === "/ws/current") {
      const clientId = generateUlid();
      if (server.upgrade(req, { data: { kind: "monitor", clientId, port } })) {
        return undefined;
      }
      return json({ detail: "WebSocket upgrade failed" }, 400);
    }

    if (path.startsWith("/ws/chat")) {
      const clientId = generateUlid();
      const suffix = path.replace(/^\/ws\/chat\/?/, "");
      const modelId =
        suffix && suffix !== "allowed" ? decodeURIComponent(suffix) : undefined;
      if (
        server.upgrade(req, { data: { kind: "chat", clientId, port, modelId } })
      ) {
        return undefined;
      }
      return json({ detail: "WebSocket upgrade failed" }, 400);
    }

    // --- Health routes ---
    const appHealth = {
      status: "ok",
      models_cached: cachedModels.length,
      allowed_models: cachedModels.filter((m) => m.allowed).length,
      active_queries: getActiveCount(),
      connected_clients: connectedClients.size,
    };

    if (path === "/health/app") return json(appHealth);

    if (path === "/health/gemini") {
      const t0 = performance.now();
      let reachable = false;
      try {
        const ping = await fetch(`${CONN_URL}/models`, {
          headers: { Authorization: `Bearer ${ENV_CONNECTION_KEY}` },
        });
        reachable = ping.ok;
      } catch {
        reachable = false;
      }
      const latency_ms = Number((performance.now() - t0).toFixed(2));
      return json({
        reachable,
        latency_ms,
        sample_model: cachedModels[0]?.id ?? "auto/coding:free",
      });
    }

    if (path === "/health") {
      const t0 = performance.now();
      let reachable = false;
      try {
        const ping = await fetch(`${CONN_URL}/models`, {
          headers: { Authorization: `Bearer ${ENV_CONNECTION_KEY}` },
        });
        reachable = ping.ok;
      } catch {
        reachable = false;
      }
      const latency_ms = Number((performance.now() - t0).toFixed(2));
      return json({
        status: "ok",
        app: appHealth,
        gemini: {
          reachable,
          latency_ms,
          sample_model: cachedModels[0]?.id ?? "auto/coding:free",
        },
      });
    }

    // --- Model routes ---
    if (
      path === "/models/allowed" ||
      path === "/models/all" ||
      path === "/models/text" ||
      path === "/models/image" ||
      path === "/models/multi"
    ) {
      if (url.searchParams.get("refresh") === "true") {
        await refreshModelsFromFreeAI();
      }
      const filtered = filterModelsByPath(path, cachedModels);
      const disallowedCount = cachedModels.filter((m) => !m.allowed).length;
      return json({
        models: filtered,
        disallowed_count: disallowedCount,
      });
    }

    if (path.startsWith("/models/")) {
      const lookup = decodeURIComponent(path.replace(/^\/models\/(name\/)?/, ""));
      const found = cachedModels.find((m) => m.id === lookup || m.name === lookup);
      return found ? json(found) : json({ detail: "Model not found" }, 404);
    }

    // --- Current Telemetry / Monitor ---
    if (path === "/current") {
      const activeOnly = url.searchParams.get("active_only") !== "false";
      return json(buildMonitorSnapshot(activeOnly));
    }

    if (path.startsWith("/current/")) {
      const cid = path.slice("/current/".length);
      const found = sessions.get(cid);
      if (!found) return json({ detail: "Chat ID not found" }, 404);
      return json({
        chat_id: found.chat_id,
        client_id: found.client_id,
        model_id: found.model_id,
        active: found.active,
        query: found.query,
        response_stream: found.response_stream_preview,
        response_total_chars: found.response_total_chars,
        updated_at: found.updated_at,
      });
    }

    // --- HTTP POST Chat ---
    if (req.method === "POST" && path.startsWith("/chat")) {
      const httpClientId = generateUlid();
      try {
        const body = (await req.json()) as {
          query?: string;
          model_id?: string | null;
          system_instruction?: string | null;
          chat_id?: string;
        };

        const query = body.query?.trim();
        if (!query) return json({ detail: "Missing query" }, 400);

        const suffix = path.replace(/^\/chat\/?/, "");
        const model =
          body.model_id ||
          (suffix && suffix !== "allowed" ? decodeURIComponent(suffix) : "auto/coding:free");
        const chatid = body.chat_id || generateUlid();

        const msgs: Array<{ role: "system" | "user"; content: string }> = [];
        if (body.system_instruction) {
          msgs.push({ role: "system", content: body.system_instruction });
        }
        msgs.push({ role: "user", content: query });

        sessions.set(chatid, {
          chat_id: chatid,
          client_id: httpClientId,
          model_id: model,
          query,
          response_stream_preview: "",
          response_total_chars: 0,
          active: true,
          messages: [],
          updated_at: Date.now(),
        });
        logMonitorEvent("HTTP_QUERY", {
          clientId: httpClientId,
          port,
          query,
        });
        broadcastTelemetry();

        const res = await askFreeAI(msgs, { chatid, model });
        const fullText = res.message.content || "";

        sessions.set(chatid, {
          chat_id: chatid,
          client_id: httpClientId,
          model_id: res.model,
          query,
          response_stream_preview: getTail200(fullText),
          response_total_chars: fullText.length,
          active: false,
          messages: res.messages,
          updated_at: Date.now(),
        });
        logMonitorEvent("HTTP_RESPONSE", {
          clientId: httpClientId,
          port,
          query,
          response: fullText,
        });
        broadcastTelemetry();

        return json({
          chat_id: res.chatid,
          client_id: httpClientId,
          ulid: res.message.ulid,
          model_id: res.model,
          output: fullText,
          chunks_received: 1,
          messages: res.messages,
        });
      } catch (err) {
        return json({ detail: (err as Error).message }, 500);
      }
    }

    // --- Static file serving for the gemmi frontend ---
    const fileMap: Record<string, string> = {
      "/": "./prime.html",
      "/extra.html": "./extras.html",
    };
    const filePath = fileMap[path] ?? `.${path}`;
    const file = Bun.file(filePath);
    if (await file.exists()) {
      return new Response(file);
    }

    return json({ detail: "Not found" }, 404);
  };
}

const wsHandler: Parameters<typeof Bun.serve<WsData>>[0]["websocket"] = {
  open(ws) {
    connectedClients.set(ws.data.clientId, {
      client_id: ws.data.clientId,
      kind: ws.data.kind,
      port: ws.data.port,
      connected_at: Date.now(),
      last_chat_id: null,
    });

    if (ws.data.kind === "monitor") {
      monitorClients.add(ws);
    }

    logMonitorEvent(`WS_CONNECT (${ws.data.kind})`, {
      clientId: ws.data.clientId,
      port: ws.data.port,
    });
    broadcastTelemetry();
  },

  async message(ws, raw) {
    if (ws.data.kind !== "chat") return;

    try {
      const body = JSON.parse(String(raw)) as {
        query?: string;
        model_id?: string | null;
        system_instruction?: string | null;
        chat_id?: string;
      };

      const query = body.query?.trim();
      if (!query) {
        ws.send(JSON.stringify({ event: "error", detail: "Missing query" }));
        return;
      }

      const chatid = body.chat_id || generateUlid();
      const model = body.model_id || ws.data.modelId || "auto/coding:free";

      const clientRecord = connectedClients.get(ws.data.clientId);
      if (clientRecord) {
        clientRecord.last_chat_id = chatid;
      }

      ws.send(
        JSON.stringify({
          event: "started",
          chat_id: chatid,
          client_id: ws.data.clientId,
          model_id: model,
        })
      );

      sessions.set(chatid, {
        chat_id: chatid,
        client_id: ws.data.clientId,
        model_id: model,
        query,
        response_stream_preview: "",
        response_total_chars: 0,
        active: true,
        messages: [],
        updated_at: Date.now(),
      });
      logMonitorEvent("WS_QUERY", {
        clientId: ws.data.clientId,
        port: ws.data.port,
        query,
      });
      broadcastTelemetry();

      const msgs: Array<{ role: "system" | "user"; content: string }> = [];
      if (body.system_instruction) {
        msgs.push({ role: "system", content: body.system_instruction });
      }
      msgs.push({ role: "user", content: query });

      const res = await askFreeAI(msgs, { chatid, model });
      const fullText = res.message.content || "";

      sessions.set(chatid, {
        chat_id: chatid,
        client_id: ws.data.clientId,
        model_id: res.model,
        query,
        response_stream_preview: getTail200(fullText),
        response_total_chars: fullText.length,
        active: false,
        messages: res.messages,
        updated_at: Date.now(),
      });
      logMonitorEvent("WS_RESPONSE", {
        clientId: ws.data.clientId,
        port: ws.data.port,
        query,
        response: fullText,
      });
      broadcastTelemetry();

      ws.send(
        JSON.stringify({
          event: "chunk",
          text: fullText,
          chunk_index: 1,
          ulid: res.message.ulid,
        })
      );
      ws.send(
        JSON.stringify({
          event: "done",
          chat_id: res.chatid,
          client_id: ws.data.clientId,
          ulid: res.message.ulid,
          model_id: res.model,
          output: fullText,
          messages: res.messages,
        })
      );
    } catch (err) {
      ws.send(JSON.stringify({ event: "error", detail: (err as Error).message }));
    }
  },

  close(ws) {
    connectedClients.delete(ws.data.clientId);
    monitorClients.delete(ws);
    logMonitorEvent(`WS_DISCONNECT (${ws.data.kind})`, {
      clientId: ws.data.clientId,
      port: ws.data.port,
    });
    broadcastTelemetry();
  },
};

PORTS.map((port) =>
  Bun.serve<WsData>({
    port,
    fetch: createFetchHandler(port),
    websocket: wsHandler,
  })
);

const loc = getServerLocation();
console.log("========================================");
console.log(" FreeAI <-> Gemmi Server Started");
console.log("----------------------------------------");
console.log(` Hostname : ${loc.hostname}`);
console.log(` Platform : ${loc.platform}`);
console.log(` PID      : ${loc.pid}`);
console.log(` Directory: ${loc.cwd}`);
console.log(` Local    : ${loc.urls.join("  |  ")}`);
if (loc.lan_urls.length > 0) {
  console.log(` LAN      : ${loc.lan_urls.join("  |  ")}`);
}
console.log(` Models   : ${cachedModels.length} loaded`);
console.log("========================================");
