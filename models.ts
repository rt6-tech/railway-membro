// models.ts
import { CONN_URL, DEFAULT_MODEL, ENV_CONNECTION_KEY } from "./config";

export type GemmiModel = {
  id: string;
  name: string;
  display_name: string;
  allowed: boolean;
  capabilities: string[];
};

let cachedModels: GemmiModel[] = [
  {
    id: DEFAULT_MODEL,
    name: DEFAULT_MODEL,
    display_name: "FreeAI Auto Coding",
    allowed: true,
    capabilities: ["text", "coding"],
  },
];

function inferCapabilities(id: string): string[] {
  const lowerId = id.toLowerCase();
  const caps = ["text"];

  if (lowerId.includes("code") || lowerId.includes("coding")) {
    caps.push("coding");
  }
  if (
    lowerId.includes("reason") ||
    lowerId.includes("nemotron") ||
    lowerId.includes("savant")
  ) {
    caps.push("reasoning");
  }
  if (lowerId.includes("tool") || lowerId.includes("nemotron")) {
    caps.push("tools");
  }
  if (lowerId.includes("chat")) {
    caps.push("fast");
  }
  if (lowerId.includes("vision") || lowerId.includes("image")) {
    caps.push("image");
  }
  if (lowerId.includes("multi")) {
    caps.push("multi");
  }

  return caps;
}

export function getCachedModels(): GemmiModel[] {
  return cachedModels;
}

export function getAllowedCount(): number {
  return cachedModels.filter((m) => m.allowed).length;
}

export function getDisallowedCount(): number {
  return cachedModels.filter((m) => !m.allowed).length;
}

export async function refreshModels(): Promise<GemmiModel[]> {
  try {
    const res = await fetch(`${CONN_URL}/models`, {
      headers: { Authorization: `Bearer ${ENV_CONNECTION_KEY}` },
    });
    if (!res.ok) return cachedModels;

    const payload = (await res.json()) as {
      data?: Array<{ id: string; name?: string }>;
    };

    if (Array.isArray(payload.data) && payload.data.length > 0) {
      cachedModels = payload.data.map((m) => ({
        id: m.id,
        name: m.id,
        display_name: m.name || m.id,
        allowed: true,
        capabilities: inferCapabilities(m.id),
      }));
    }
  } catch (err) {
    console.warn("Could not fetch FreeAI /models, keeping cache:", err);
  }
  return cachedModels;
}

export function filterModels(path: string): GemmiModel[] {
  if (path === "/models/allowed") return cachedModels.filter((m) => m.allowed);
  if (path === "/models/image") {
    return cachedModels.filter((m) => m.capabilities.includes("image"));
  }
  if (path === "/models/multi") {
    return cachedModels.filter((m) => m.capabilities.length > 1);
  }
  if (path === "/models/text") {
    return cachedModels.filter((m) => m.capabilities.includes("text"));
  }
  return cachedModels; // /models/all
}

export function findModel(lookup: string): GemmiModel | undefined {
  return cachedModels.find((m) => m.id === lookup || m.name === lookup);
}

export async function pingUpstream(): Promise<{
  reachable: boolean;
  latency_ms: number;
  sample_model: string;
}> {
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
  return {
    reachable,
    latency_ms: Number((performance.now() - t0).toFixed(2)),
    sample_model: cachedModels[0]?.id ?? DEFAULT_MODEL,
  };
}
