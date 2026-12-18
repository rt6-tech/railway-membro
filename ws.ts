// ws.ts
import type { ServerWebSocket } from "bun";
import { DEFAULT_MODEL } from "./config";
import { askFreeAI, generateUlid } from "./main";
import {
  finishSession,
  registerWsClient,
  startSession,
  unregisterWsClient,
  type TokenUsage,
  type WsData,
} from "./monitor";

export const wsHandler = {
  open(ws: ServerWebSocket<WsData>) {
    registerWsClient(ws);
  },

  async message(ws: ServerWebSocket<WsData>, raw: string | Buffer) {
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
      const model = body.model_id || ws.data.modelId || DEFAULT_MODEL;

      ws.send(
        JSON.stringify({
          event: "started",
          chat_id: chatid,
          client_id: ws.data.clientId,
          model_id: model,
        })
      );

      startSession(chatid, ws.data.clientId, model, query, ws.data.port, "WS");

      const msgs: Array<{ role: "system" | "user"; content: string }> = [];
      if (body.system_instruction) {
        msgs.push({ role: "system", content: body.system_instruction });
      }
      msgs.push({ role: "user", content: query });

      const res = await askFreeAI(msgs, { chatid, model });
      const fullText = res.message.content || "";
      const tokens: TokenUsage | null = res.usage ?? null;

      finishSession(
        chatid,
        ws.data.clientId,
        res.model,
        query,
        fullText,
        tokens,
        res.messages,
        ws.data.port,
        "WS"
      );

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
          tokens,
          usage: res.usage ?? null,
          messages: res.messages,
        })
      );
    } catch (err) {
      ws.send(JSON.stringify({ event: "error", detail: (err as Error).message }));
    }
  },

  close(ws: ServerWebSocket<WsData>) {
    unregisterWsClient(ws);
  },
};