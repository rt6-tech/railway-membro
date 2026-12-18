// freeai.ts

const CONN_URL = "https://www.freeai.com/api/v1";
const ENV_CONNECTION_KEY = Bun.env.CONNECTION_KEY_FREEAI;

if (!ENV_CONNECTION_KEY) {
  console.error("Missing CONNECTION_KEY_FREEAI in environment variables.");
  process.exit(1);
}

// --- Zero-dependency ULID Generator ---
const CROCKFORD_BASE32 = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

export function generateUlid(time: number = Date.now()): string {
  // 48-bit timestamp -> 10 chars
  let ts = time;
  let timeChars = "";
  for (let i = 0; i < 10; i++) {
    timeChars = CROCKFORD_BASE32[ts % 32] + timeChars;
    ts = Math.floor(ts / 32);
  }

  // 80-bit cryptographic randomness -> 16 chars
  const randomBytes = new Uint8Array(10);
  crypto.getRandomValues(randomBytes);

  let randChars = "";
  let buffer = 0;
  let bitsLeft = 0;
  for (const byte of randomBytes) {
    buffer = (buffer << 8) | byte;
    bitsLeft += 8;
    while (bitsLeft >= 5) {
      bitsLeft -= 5;
      randChars += CROCKFORD_BASE32[(buffer >> bitsLeft) & 31];
    }
  }
  return timeChars + randChars;
}

// --- Types ---

// What your frontend & backend store/exchange
export interface CoupledMessage {
  chatid: string;
  ulid: string;
  role: "system" | "user" | "assistant";
  content: string;
}

// Strict OpenAI-compatible payload sent to FreeAI
interface ApiChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

interface ApiChatCompletionRequest {
  model: string;
  messages: ApiChatMessage[];
  temperature?: number;
  max_tokens?: number;
  stream?: boolean;
}

interface ApiChatCompletionResponse {
  id: string;
  object: string;
  created: number;
  model: string;
  choices: {
    index: number;
    message: ApiChatMessage;
    finish_reason: string | null;
  }[];
  usage?: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
  };
}

// Coupled response returned to your frontend
export interface CoupledChatResponse {
  chatid: string;
  id: string;
  model: string;
  created: number;
  message: CoupledMessage;
  messages: CoupledMessage[]; // Full thread with chatid + ulid on every block
  usage?: ApiChatCompletionResponse["usage"];
}

// --- Helpers ---

/**
 * Ensures every message in the array has a chatid and ulid.
 */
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

/**
 * Sends a chat completion request to FreeAI and returns coupled message blocks.
 */
export async function askFreeAI(
  rawMessages: Array<Partial<CoupledMessage> & ApiChatMessage>,
  options?: {
    chatid?: string;
    model?: string;
  }
): Promise<CoupledChatResponse> {
  const chatid = options?.chatid ?? generateUlid();
  const model = options?.model ?? "auto/coding:free";

  // 1. Guarantee chatid & ulid on all incoming message blocks
  const coupledInput = ensureMessageIds(rawMessages, chatid);

  // 2. Strip custom IDs before calling FreeAI
  const apiMessages: ApiChatMessage[] = coupledInput.map(({ role, content }) => ({
    role,
    content,
  }));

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

  const data = (await response.json()) as ApiChatCompletionResponse;
  const choice = data.choices[0]?.message;

  // 3. Wrap the assistant reply with the same chatid and a fresh ulid
  const assistantMessage: CoupledMessage = {
    chatid,
    ulid: generateUlid(),
    role: choice?.role ?? "assistant",
    content: choice?.content ?? "",
  };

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

// Run directly with: bun run freeai.ts
if (import.meta.main) {
  try {
    const chatid = generateUlid(); // Or pass an existing chatid from the frontend
    const result = await askFreeAI(
      [{ role: "user", content: "What is Pi" }],
      { chatid }
    );

    console.log(JSON.stringify(result, null, 2));
  } catch (err) {
    console.error("Request failed:", err);
  }
}
