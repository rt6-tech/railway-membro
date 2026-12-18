// freeaiClient.ts
import { CONN_URL, DEFAULT_MODEL, ENV_CONNECTION_KEY } from "./config";
import {
  ensureMessageIds,
  stripCouplingIds,
  wrapAssistantMessage,
} from "./coupling";
import type {
  ApiChatCompletionRequest,
  ApiChatCompletionResponse,
  ApiChatMessage,
  CoupledChatResponse,
  CoupledMessage,
} from "./types";
import { generateUlid } from "./ulid";

export async function callFreeAICompletions(
  apiMessages: ApiChatMessage[],
  model: string = DEFAULT_MODEL
): Promise<ApiChatCompletionResponse> {
  if (!ENV_CONNECTION_KEY) {
    throw new Error("Missing CONNECTION_KEY_FREEAI (or ENV_CONNECTION_KEY).");
  }

  const response = await fetch(`${CONN_URL}/chat/completions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${ENV_CONNECTION_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model,
      messages: apiMessages,
    } satisfies ApiChatCompletionRequest),
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(
      `FreeAI API error (${response.status} ${response.statusText}): ${errorText}`
    );
  }

  return (await response.json()) as ApiChatCompletionResponse;
}

export async function askFreeAI(
  rawMessages: Array<Partial<CoupledMessage> & ApiChatMessage>,
  options?: {
    chatid?: string;
    model?: string;
  }
): Promise<CoupledChatResponse> {
  const chatid = options?.chatid ?? generateUlid();
  const model = options?.model ?? DEFAULT_MODEL;

  const coupledInput = ensureMessageIds(rawMessages, chatid);
  const apiMessages = stripCouplingIds(coupledInput);

  const data = await callFreeAICompletions(apiMessages, model);
  const choice = data.choices[0]?.message;

  const assistantMessage = wrapAssistantMessage(
    chatid,
    choice?.content ?? "",
    choice?.role ?? "assistant"
  );

  return {
    chatid,
    id: data.id,
    model: data.model,
    created: data.created,
    message: assistantMessage,
    messages: [...coupledInput, assistantMessage],
    usage: data.usage,
  };
}