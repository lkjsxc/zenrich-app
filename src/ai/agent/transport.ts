import { selectedModelId } from "../local-selection";
import type { Provider } from "../../core/schema";
import { isLocalProvider } from "../local-provider";
import { bindProvider, ProviderError, transport } from "../providers";
import {
  decoder,
  encode,
  type EmitDelta,
  type Message,
  type Reply,
} from "./protocol";

async function* chunks(
  response: Response,
  signal: AbortSignal,
  limit = 4_000_000,
) {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("empty_response");
  const decode = new TextDecoder();
  const cancel = () => void reader.cancel().catch(() => {});
  signal.addEventListener("abort", cancel, { once: true });
  try {
    while (true) {
      signal.throwIfAborted();
      const chunk = await reader.read();
      signal.throwIfAborted();
      if (chunk.done) break;
      limit -= chunk.value.byteLength;
      if (limit < 0) throw new Error("response_limit");
      yield decode.decode(chunk.value, { stream: true });
    }
    yield decode.decode();
  } finally {
    signal.removeEventListener("abort", cancel);
    cancel();
  }
}

async function read(
  response: Response,
  signal: AbortSignal,
  decode: ReturnType<typeof decoder>,
) {
  let pending = "",
    json = false;
  const dispatch = (event: string) => {
    const data = event
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trimStart())
      .join("\n");
    if (data === "[DONE]") return true;
    if (data.trim()) decode.frame(JSON.parse(data));
    signal.throwIfAborted();
    return false;
  };
  for await (const piece of chunks(response, signal)) {
    pending += piece;
    // Some compatible endpoints silently ignore stream=true.
    if (json || pending.trimStart().startsWith("{")) {
      json = true;
      continue;
    }
    let match;
    while ((match = /\r?\n\r?\n/.exec(pending))) {
      const event = pending.slice(0, match.index);
      pending = pending.slice(match.index + match[0].length);
      if (dispatch(event)) return decode.finish(true);
    }
  }
  if (json) decode.frame(JSON.parse(pending));
  else if (pending && dispatch(pending)) return decode.finish(true);
  return decode.finish(json);
}

export class ToolsUnsupported extends Error {}

/** How each protocol says that the reply has to call a tool. */
function required(protocol: Provider["protocol"]) {
  if (protocol === "gemini")
    return { toolConfig: { functionCallingConfig: { mode: "ANY" } } };
  return {
    tool_choice: protocol === "anthropic" ? { type: "any" } : "required",
  };
}

/** Routes where a switch affects the request. Other compatible endpoints
 * may still send reasoning deltas without accepting a thinking parameter. */
export function canThink(p: Provider) {
  if (isLocalProvider(p)) return true;
  if (p.protocol === "responses")
    return !/^(?:gpt-4|gpt-3|classic)/i.test(p.model);
  if (p.protocol === "gemini") return !/gemini-(?:1|2\.0)/i.test(p.model);
  if (p.protocol === "anthropic")
    return !/claude-(?:[12]|3-(?!7))/i.test(p.model);
  return /^https:\/\/openrouter\.ai\/api\/v1\/?$/i.test(p.baseUrl);
}

function thinkingOptions(p: Provider, base: Record<string, unknown>) {
  switch (p.protocol) {
    case "responses":
      return { reasoning: { summary: "auto" } };
    case "gemini":
      return {
        generationConfig: {
          ...(base.generationConfig as object),
          thinkingConfig: { includeThoughts: true },
        },
      };
    case "anthropic":
      return {
        thinking:
          /claude-(?:opus|sonnet)-4[.-][6-9]|claude-.*-[5-9](?:-|$)/i.test(
            p.model,
          )
            ? { type: "adaptive" }
            : { type: "enabled", budget_tokens: 1024 },
        max_tokens: p.maxTokens + 1024,
      };
    case "openai":
      return { reasoning: { enabled: true } };
  }
}

export function connect(
  provider: Provider,
  system: string,
  parentSignal: AbortSignal,
  maxTokens = provider.maxTokens,
  think = true,
) {
  const local = isLocalProvider(provider);
  const modelId = selectedModelId();
  const binding = local
    ? undefined
    : bindProvider(provider, "", parentSignal, system);
  const signal = binding?.signal ?? parentSignal;
  const protocol = local ? "openai" : provider.protocol;
  let streaming = true;
  let requestThinking = think && canThink(provider);
  /** Some services and thinking models refuse to be told to use a tool. */
  let forcing = true;
  async function request(
    history: Message[],
    tools: boolean,
    emit: EmitDelta,
    /** The reply must be a lookup. */
    lookUp = false,
  ): Promise<Reply> {
    signal.throwIfAborted();
    const chat = encode(protocol, history, tools || local);
    const decode = decoder(protocol, (d) => {
      if (think || d.type !== "thinking_delta") emit(d);
    });
    if (!binding) {
      const { streamLocal } = await import("../local");
      const choice = await streamLocal(
        system,
        // The definitions stay in every request: they are at the start of the
        // prompt, so leaving them out would make the server read it all again.
        {
          ...chat,
          think: requestThinking,
          tool_choice: !tools ? "none" : lookUp ? "required" : "auto",
        },
        maxTokens,
        signal,
        decode.snapshot,
        modelId,
      );
      decode.frame({ choices: [choice] });
      return decode.finish();
    }
    const { url, headers, body } = binding.request;
    const base = body as Record<string, unknown>;
    while (true) {
      signal.throwIfAborted();
      const force = tools && lookUp && forcing;
      const config = {
        ...base,
        ...(requestThinking ? thinkingOptions(provider, base) : {}),
        tools: chat.tools,
        ...(force ? required(protocol) : {}),
      };
      if (protocol === "gemini")
        Object.assign(config, { contents: chat.messages });
      else if (protocol === "responses")
        Object.assign(config, {
          input: chat.messages,
          stream: streaming,
          include: ["reasoning.encrypted_content"],
        });
      else
        Object.assign(config, {
          messages:
            protocol === "openai"
              ? [{ role: "system", content: system }, ...chat.messages]
              : chat.messages,
          stream: streaming,
        });
      const target =
        streaming && protocol === "gemini"
          ? url.replace(/:generateContent$/, ":streamGenerateContent?alt=sse")
          : url;
      const init = {
        method: "POST",
        headers,
        body: JSON.stringify(config),
        signal,
        credentials: "omit",
        redirect: "error",
        maxRedirections: 0,
      } as const;
      const response = await transport(target, init);
      if (response.ok) return read(response, signal, decode);
      const status = response.status;
      if ([400, 404, 405, 406, 415, 422, 501].includes(status)) {
        let detail = "";
        if (response.body)
          for await (const part of chunks(response, signal, 64000))
            detail += part;
        if (
          requestThinking &&
          [400, 422].includes(status) &&
          (/think|reason|summary|budget_tokens/i.test(detail) ||
            !/tool|stream/i.test(detail))
        ) {
          requestThinking = false;
          continue;
        }
        // Asked again without the demand, which the model is then free to miss.
        if (force && status !== 404) {
          forcing = false;
          continue;
        }
        if (
          tools &&
          /\btools?\b|function.call/i.test(detail) &&
          /unsupported|not support|not available|unknown|not allowed|unrecognized|doesn't support/i.test(
            detail,
          )
        )
          throw new ToolsUnsupported();
        if (
          streaming &&
          (/stream|event-stream/i.test(detail) ||
            [405, 406, 415, 501].includes(status) ||
            (protocol === "gemini" && status === 404))
        ) {
          streaming = false;
          continue;
        }
      } else await response.body?.cancel().catch(() => {});
      throw new ProviderError(
        "provider_http_error",
        status,
        [429, 502, 503, 504].includes(status) ? "transient" : "permanent",
      );
    }
  }
  return { signal, request, think, close: () => binding?.unsubscribe() };
}
