// types.ts
export type ChatRole = "system" | "user" | "assistant";

export interface ApiChatMessage {
  role: ChatRole;
  content: string;
}

export interface CoupledMessage extends ApiChatMessage {
  chatid: string;
  ulid: string;
}

export interface TokenUsage {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
}

export interface ApiChatCompletionRequest {
  model: string;
  messages: ApiChatMessage[];
  temperature?: number;
  max_tokens?: number;
  stream?: boolean;
}

export interface ApiChatCompletionResponse {
  id: string;
  object: string;
  created: number;
  model: string;
  choices: {
    index: number;
    message: ApiChatMessage;
    finish_reason: string | null;
  }[];
  usage?: TokenUsage;
}

export interface CoupledChatResponse {
  chatid: string;
  id: string;
  model: string;
  created: number;
  message: CoupledMessage;
  messages: CoupledMessage[];
  usage?: TokenUsage;
}