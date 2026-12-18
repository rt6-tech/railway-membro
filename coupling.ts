// coupling.ts
import type { ApiChatMessage, CoupledMessage } from "./types";
import { generateUlid } from "./ulid";

export function ensureMessageIds(
  messages: Array<Partial<CoupledMessage> & ApiChatMessage>,
  chatid: string
): CoupledMessage[] {
  return messages.map((msg) => ({
    chatid: msg.chatid || chatid,
    ulid: msg.ulid || generateUlid(),
    role: msg.role,
    content: msg.content,
  }));
}

export function stripCouplingIds(messages: CoupledMessage[]): ApiChatMessage[] {
  return messages.map(({ role, content }) => ({ role, content }));
}

export function wrapAssistantMessage(
  chatid: string,
  content: string,
  role: CoupledMessage["role"] = "assistant"
): CoupledMessage {
  return {
    chatid,
    ulid: generateUlid(),
    role,
    content,
  };
}