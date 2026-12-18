// routes.ts
import {
  CORS_HEADERS,
  DEFAULT_MODEL,
  jsonResponse,
  STATIC_FILE_MAP,
} from "./config";
import { askFreeAI, generateUlid } from "./main";
import {
  filterModels,
  findModel,
  getAllowedCount,
  getCachedModels,
  getDisallowedCount,
  pingUpstream,
  refreshModels,
} from "./models";
import {
  buildMonitorSnapshot,
  finishSession,
  getActiveCount,
  getClientCount,
  getSessionById,
  startSession,
  type TokenUsage,
  type WsData,
} from "./monitor";

async function handleHealth(path: string): Promise<Response> {
  const appHealth = {
    status: "ok",
    models_cached: getCachedModels().length,
    allowed_models: getAllowedCount(),
    active_queries: getActiveCount(),
    connected_clients: getClientCount(),
  };

  if (path === "/health/app") return jsonResponse(appHealth);
  if (path === "/health/gemini") return jsonResponse(await pingUpstream());
  return jsonResponse({
    status: "ok",
    app: appHealth,
    gemini: await pingUpstream(),
  });
}

async function handleModels(path: string, url: URL): Promise<Response> {
  const listPaths = [
    "/models/allowed",
    "/models/all",
    "/models/text",
    "/models/image",
    "/models/multi",
  ];

  if (listPaths.includes(path)) {
    if (url.searchParams.get("refresh") === "true") {
      await refreshModels();
    }
    return jsonResponse({
      models: filterModels(path),
      disallowed_count: getDisallowedCount(),
    });
  }

  const lookup = decodeURIComponent(path.replace(/^\/models\/(name\/)?/, ""));
  const found = findModel(lookup);
  return found ? jsonResponse(found) : jsonResponse({ detail: "Model not found" }, 404);
}

function handleCurrent(path: string, url: URL): Response {
  if (path === "/current") {
    const activeOnly = url.searchParams.get("active_only") !== "false";
    return jsonResponse(buildMonitorSnapshot(activeOnly));
  }
  const cid = path.slice("/current/".length);
  const found = getSessionById(cid);
  return found ? jsonResponse(found) : jsonResponse({ detail: "Chat ID not found" }, 404);
}

async function handlePostChat(req: Request, path: string, port: number): Promise<Response> {
  const httpClientId = generateUlid();
  try {
    const body = (await req.json()) as {
      query?: string;
      model_id?: string | null;
      system_instruction?: string | null;
      chat_id?: string;
    };

    const query = body.query?.trim();
    if (!query) return jsonResponse({ detail: "Missing query" }, 400);

    const suffix = path.replace(/^\/chat\/?/, "");
    const model =
      body.model_id ||
      (suffix && suffix !== "allowed" ? decodeURIComponent(suffix) : DEFAULT_MODEL);
    const chatid = body.chat_id || generateUlid();

    const msgs: Array<{ role: "system" | "user"; content: string }> = [];
    if (body.system_instruction) {
      msgs.push({ role: "system", content: body.system_instruction });
    }
    msgs.push({ role: "user", content: query });

    startSession(chatid, httpClientId, model, query, port, "HTTP");

    const res = await askFreeAI(msgs, { chatid, model });
    const fullText = res.message.content || "";
    const tokens: TokenUsage | null = res.usage ?? null;

    finishSession(
      chatid,
      httpClientId,
      res.model,
      query,
      fullText,
      tokens,
      res.messages,
      port,
      "HTTP"
    );

    return jsonResponse({
      chat_id: res.chatid,
      client_id: httpClientId,
      ulid: res.message.ulid,
      model_id: res.model,
      output: fullText,
      chunks_received: 1,
      tokens,
      usage: res.usage ?? null,
      messages: res.messages,
    });
  } catch (err) {
    return jsonResponse({ detail: (err as Error).message }, 500);
  }
}

async function handleStatic(path: string): Promise<Response | null> {
  const filePath = STATIC_FILE_MAP[path] ?? `.${path}`;
  const file = Bun.file(filePath);
  return (await file.exists()) ? new Response(file) : null;
}

export function createFetchHandler(port: number) {
  return async (req: Request, server: ReturnType<typeof Bun.serve<WsData>>) => {
    const url = new URL(req.url);
    const path = url.pathname;

    if (req.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    // WebSocket upgrades
    if (path === "/ws/current") {
      const ok = server.upgrade(req, {
        data: { kind: "monitor", clientId: generateUlid(), port },
      });
      return ok ? undefined : jsonResponse({ detail: "WebSocket upgrade failed" }, 400);
    }

    if (path.startsWith("/ws/chat")) {
      const suffix = path.replace(/^\/ws\/chat\/?/, "");
      const modelId =
        suffix && suffix !== "allowed" ? decodeURIComponent(suffix) : undefined;
      const ok = server.upgrade(req, {
        data: { kind: "chat", clientId: generateUlid(), port, modelId },
      });
      return ok ? undefined : jsonResponse({ detail: "WebSocket upgrade failed" }, 400);
    }

    // HTTP routes
    if (path === "/health" || path.startsWith("/health/")) return handleHealth(path);
    if (path.startsWith("/models/")) return handleModels(path, url);
    if (path === "/current" || path.startsWith("/current/")) return handleCurrent(path, url);
    if (req.method === "POST" && path.startsWith("/chat")) {
      return handlePostChat(req, path, port);
    }

    const staticRes = await handleStatic(path);
    if (staticRes) return staticRes;

    return jsonResponse({ detail: "Not found" }, 404);
  };
}