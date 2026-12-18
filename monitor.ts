// monitor.ts
import type { ServerWebSocket } from "bun";
import { getServerLocation, STREAM_PREVIEW_LIMIT } from "./config";
import type { CoupledMessage } from "./main";

export type WsData = {
  kind: "chat" | "monitor";
  clientId: string;
  port: number;
  modelId?: string;
};

export type TokenUsage = {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
};

export type ClientInfo = {
  client_id: string;
  kind: "chat" | "monitor" | "http";
  port: number;
  connected_at: number;
  last_chat_id: string | null;
};

export type SessionRecord = {
  chat_id: string;
  client_id: string;
  model_id: string;
  query: string;
  response_stream_preview: string;
  response_total_chars: number;
  tokens: TokenUsage | null;
  active: boolean;
  messages: CoupledMessage[];
  updated_at: number;
};

const sessions = new Map<string, SessionRecord>();
const connectedClients = new Map<string, ClientInfo>();
const monitorClients = new Set<ServerWebSocket<WsData>>();

export function getTail(text: string, limit = STREAM_PREVIEW_LIMIT): string {
  return text.length <= limit ? text : text.slice(-limit);
}

export function getActiveCount(): number {
  let count = 0;
  for (const s of sessions.values()) if (s.active) count++;
  return count;
}

export function getClientCount(): number {
  return connectedClients.size;
}

export function registerWsClient(ws: ServerWebSocket<WsData>): void {
  connectedClients.set(ws.data.clientId, {
    client_id: ws.data.clientId,
    kind: ws.data.kind,
    port: ws.data.port,
    connected_at: Date.now(),
    last_chat_id: null,
  });
  if (ws.data.kind === "monitor") monitorClients.add(ws);
  logEvent(`WS_CONNECT (${ws.data.kind})`, {
    clientId: ws.data.clientId,
    port: ws.data.port,
  });
  broadcastTelemetry();
}

export function unregisterWsClient(ws: ServerWebSocket<WsData>): void {
  connectedClients.delete(ws.data.clientId);
  monitorClients.delete(ws);
  logEvent(`WS_DISCONNECT (${ws.data.kind})`, {
    clientId: ws.data.clientId,
    port: ws.data.port,
  });
  broadcastTelemetry();
}

export function startSession(
  chatId: string,
  clientId: string,
  modelId: string,
  query: string,
  port: number,
  source: "WS" | "HTTP"
): void {
  const client = connectedClients.get(clientId);
  if (client) client.last_chat_id = chatId;

  sessions.set(chatId, {
    chat_id: chatId,
    client_id: clientId,
    model_id: modelId,
    query,
    response_stream_preview: "",
    response_total_chars: 0,
    tokens: null,
    active: true,
    messages: [],
    updated_at: Date.now(),
  });

  logEvent(`${source}_QUERY`, { clientId, port, query });
  broadcastTelemetry();
}

export function finishSession(
  chatId: string,
  clientId: string,
  modelId: string,
  query: string,
  fullText: string,
  tokens: TokenUsage | null,
  messages: CoupledMessage[],
  port: number,
  source: "WS" | "HTTP"
): void {
  sessions.set(chatId, {
    chat_id: chatId,
    client_id: clientId,
    model_id: modelId,
    query,
    response_stream_preview: getTail(fullText),
    response_total_chars: fullText.length,
    tokens,
    active: false,
    messages,
    updated_at: Date.now(),
  });

  logEvent(`${source}_RESPONSE`, { clientId, port, query, response: fullText, tokens });
  broadcastTelemetry();
}

export function formatSessionSummary(s: SessionRecord) {
  return {
    chat_id: s.chat_id,
    client_id: s.client_id,
    model_id: s.model_id,
    active: s.active,
    query: s.query,
    response_stream: s.response_stream_preview,
    response_total_chars: s.response_total_chars,
    tokens: s.tokens,
    updated_at: s.updated_at,
  };
}

export function getSessionById(chatId: string) {
  const found = sessions.get(chatId);
  return found ? formatSessionSummary(found) : null;
}

export function buildMonitorSnapshot(activeOnly = false) {
  const sessionList = Array.from(sessions.values())
    .filter((s) => (activeOnly ? s.active : true))
    .map(formatSessionSummary);

  return {
    server: getServerLocation(),
    connected_clients_count: connectedClients.size,
    connected_clients: Array.from(connectedClients.values()),
    active_queries: getActiveCount(),
    sessions: sessionList,
  };
}

export function broadcastTelemetry(): void {
  const payload = JSON.stringify(buildMonitorSnapshot(false));
  for (const ws of monitorClients) ws.send(payload);
}

export function logEvent(
  event: string,
  details: {
    clientId?: string;
    port?: number;
    query?: string;
    response?: string;
    tokens?: TokenUsage | null;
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
  if (details.tokens) {
    lines.push(
      `  tokens   : prompt=${details.tokens.prompt_tokens}, completion=${details.tokens.completion_tokens}, total=${details.tokens.total_tokens}`
    );
  }
  if (details.response !== undefined) {
    const tail = getTail(details.response).replace(/\s+/g, " ");
    lines.push(`  response : ${tail}`);
  }
  console.log(lines.join("\n"));
}