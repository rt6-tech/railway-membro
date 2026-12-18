// main.ts
export { generateUlid } from "./ulid";
export {
  ensureMessageIds,
  stripCouplingIds,
  wrapAssistantMessage,
} from "./coupling";
export { askFreeAI, callFreeAICompletions } from "./freeaiClient";
export type {
  ApiChatCompletionRequest,
  ApiChatCompletionResponse,
  ApiChatMessage,
  ChatRole,
  CoupledChatResponse,
  CoupledMessage,
  TokenUsage,
} from "./types";

import { askFreeAI } from "./freeaiClient";
import { generateUlid } from "./ulid";

// Standalone CLI test: bun run main.ts
if (import.meta.main) {
  try {
    const result = await askFreeAI(
      [{ role: "user", content: "What is Pi" }],
      { chatid: generateUlid() }
    );
    console.log(JSON.stringify(result, null, 2));
  } catch (err) {
    console.error("Request failed:", err);
  }
}