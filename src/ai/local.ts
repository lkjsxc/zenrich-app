import { enqueueJob } from "./queue";
import type { Picture } from "./pictures";
import { localProvider, localSupported } from "./local-provider";
export {
  localProvider,
  localSupported,
  isLocalProvider,
} from "./local-provider";

export type LocalStatus = {
  state: "missing" | "downloading" | "verifying" | "ready" | "unsupported";
  asset: "runtime" | "model" | "vision";
  bytes: number;
  total: number;
  model: string;
  /** The optional download that lets the model look at pictures is here. */
  vision?: boolean;
};

type Call = (method: string, params: Record<string, unknown>) => Promise<any>;

async function withHelper<T>(run: (call: Call) => Promise<T>) {
  if (!localSupported()) throw new Error("Local AI unavailable.");
  if (typeof window !== "undefined" && "__TAURI_INTERNALS__" in window) {
    const { invoke } = await import("@tauri-apps/api/core");
    return run((method, params) =>
      invoke("desktop_local_ai", { method, params }),
    );
  }
  const { LocalArchive } = await import("../archive/native");
  const host = new LocalArchive();
  try {
    await host.connect();
    return await run((method, params) => host.call(method, params));
  } finally {
    host.close();
  }
}

export async function localStatus(): Promise<LocalStatus> {
  if (!localSupported())
    return {
      state: "unsupported",
      asset: "model",
      bytes: 0,
      total: 0,
      model: localProvider.model,
    };
  return withHelper((call) => call("ai-info", {}));
}

function operation<T>(
  method: "ai-prepare" | "ai-generate",
  params: Record<string, unknown>,
  signal: AbortSignal,
  progress?: (s: LocalStatus) => void,
  partial?: (snapshot: LocalSnapshot) => void,
) {
  return enqueueJob(
    { key: method, kind: "other", lane: "local" },
    signal,
    (signal) =>
      withHelper<T>(async (call) => {
        signal.throwIfAborted();
        const job = crypto.randomUUID();
        let running = false;
        try {
          let reply = await call(method, { job, ...params });
          // A reload or recent cancellation can leave a previous helper
          // draining. It owns the old job. Never cancel it on this one's behalf.
          while (reply.state === "draining") {
            signal.throwIfAborted();
            await new Promise((resolve) => setTimeout(resolve, 100));
            signal.throwIfAborted();
            reply = await call(method, { job, ...params });
          }
          running = true;
          while (reply.state === "running") {
            signal.throwIfAborted();
            if (reply.progress) progress?.(reply.progress);
            if (reply.partial) partial?.(reply.partial);
            signal.throwIfAborted();
            await new Promise((resolve) =>
              setTimeout(resolve, partial ? 80 : 250),
            );
            signal.throwIfAborted();
            reply = await call("status", { job });
          }
          running = false;
          signal.throwIfAborted();
          if (reply.state !== "done")
            throw new Error(reply.error || "Local AI failed.");
          return reply.result;
        } finally {
          if (running) await call("cancel", { job }).catch(() => {});
        }
      }),
  );
}

export async function prepareLocal(
  signal: AbortSignal,
  onProgress?: (s: LocalStatus) => void,
  /** Also download the part that looks at pictures. */
  vision = false,
) {
  const status = await operation<LocalStatus>(
    "ai-prepare",
    vision ? { vision } : {},
    signal,
    onProgress,
  );
  onProgress?.(status);
  return status;
}

export function generateLocal(
  system: string,
  prompt: string,
  maxTokens: number,
  signal: AbortSignal,
  schema?: object,
  pictures: Picture[] = [],
) {
  return operation<string>(
    "ai-generate",
    {
      system,
      prompt,
      maxTokens,
      ...(schema ? { schema } : {}),
      ...(pictures.length ? { pictures } : {}),
    },
    signal,
  );
}

type LocalSnapshot = { content: string; reasoning_content: string };
export function streamLocal(
  system: string,
  chat: {
    messages: unknown[];
    tools?: unknown[];
    tool_choice?: "none" | "auto" | "required";
  },
  maxTokens: number,
  signal: AbortSignal,
  partial: (snapshot: LocalSnapshot) => void,
) {
  return operation<unknown>(
    "ai-generate",
    { system, chat, maxTokens },
    signal,
    undefined,
    partial,
  );
}
