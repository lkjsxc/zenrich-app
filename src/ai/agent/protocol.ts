import type { Protocol } from "../../core/schema";
import type { ChatTurn } from "../chat";
import { definitions } from "./materials";

export type Call = { id: string; name: string; args: unknown };
export type Reply = { text: string; calls: Call[]; blocks: unknown[] };
export type Exchange = { reply: Reply; results: string[] };
export type Message = ChatTurn | Exchange;
export type Delta =
  | { type: "text_delta"; delta: string }
  | { type: "thinking_delta"; delta: string };
export type EmitDelta = (delta: Delta) => void;

export function encode(protocol: Protocol, history: Message[], tools: boolean) {
  const messages: unknown[] = [];
  for (const turn of history) {
    if ("role" in turn) {
      messages.push(
        protocol === "gemini"
          ? {
              role: turn.role === "assistant" ? "model" : "user",
              parts: [{ text: turn.text }],
            }
          : { role: turn.role, content: turn.text },
      );
      continue;
    }
    const {
      reply: { blocks, calls },
      results,
    } = turn;
    if (protocol === "gemini") {
      messages.push(
        { role: "model", parts: blocks },
        {
          role: "user",
          parts: calls.map(({ id, name }, i) => ({
            functionResponse: {
              name,
              ...(id ? { id } : {}),
              response: { result: results[i] },
            },
          })),
        },
      );
    } else if (protocol === "anthropic") {
      messages.push(
        { role: "assistant", content: blocks },
        {
          role: "user",
          content: calls.map(({ id }, i) => ({
            type: "tool_result",
            tool_use_id: id,
            content: results[i],
          })),
        },
      );
    } else if (protocol === "responses") {
      messages.push(
        ...blocks,
        ...calls.map(({ id }, i) => ({
          type: "function_call_output",
          call_id: id,
          output: results[i],
        })),
      );
    } else {
      messages.push(
        ...blocks,
        ...calls.map(({ id }, i) => ({
          role: "tool",
          tool_call_id: id,
          content: results[i],
        })),
      );
    }
  }
  if (protocol === "gemini")
    return {
      messages,
      tools: tools
        ? [
            {
              functionDeclarations: definitions.map(
                ({ name, description, parameters }) => ({
                  name,
                  description,
                  parametersJsonSchema: parameters,
                }),
              ),
            },
          ]
        : undefined,
    };
  if (protocol === "anthropic")
    return {
      messages,
      tools: tools
        ? definitions.map(({ name, description, parameters }) => ({
            name,
            description,
            input_schema: parameters,
          }))
        : undefined,
    };
  return {
    messages,
    tools: tools
      ? definitions.map((fn) =>
          protocol === "responses"
            ? { type: "function", ...fn, strict: false }
            : { type: "function", function: fn },
        )
      : undefined,
  };
}

// Dynamic fields are confined to the protocol boundary. Replay signed blocks
// unchanged only within the current tool loop, never as durable chat history.
type Frame = Record<string, any>;
export function decoder(protocol: Protocol, emit: EmitDelta) {
  let text = "",
    thinking = "",
    complete = false;
  let blocks: Frame[] = [];
  const argumentsByIndex = new Map<number, string>();
  const append = (value: unknown, thought = false) => {
    if (typeof value !== "string" || !value) return;
    if (thought) thinking += value;
    else text += value;
    emit({ type: thought ? "thinking_delta" : "text_delta", delta: value });
  };
  function snapshot(value: Frame) {
    const reasoning = value.reasoning_content ?? value.reasoning;
    if (typeof reasoning === "string")
      append(reasoning.slice(thinking.length), true);
    if (typeof value.content === "string")
      append(value.content.slice(text.length));
  }
  function frame(d: Frame) {
    if (
      d.error ||
      d.type === "error" ||
      d.type === "response.failed" ||
      d.type === "response.incomplete"
    )
      throw new Error("provider_failure");
    if (protocol === "openai") {
      const choice = d.choices?.[0];
      if (!choice) return;
      const part = choice.delta ?? choice.message;
      if (choice.message) snapshot(choice.message);
      else {
        append(part?.reasoning_content ?? part?.reasoning, true);
        append(part?.content);
      }
      for (const [i, call] of (part?.tool_calls ?? []).entries()) {
        const j = call.index ?? i;
        if (!Number.isInteger(j) || j < 0 || j >= 8)
          throw new Error("tool_limit");
        const block = (blocks[j] ??= {
          id: "",
          type: "function",
          function: { name: "", arguments: "" },
        });
        block.id += call.id ?? "";
        block.function.name += call.function?.name ?? "";
        block.function.arguments += call.function?.arguments ?? "";
      }
      if (
        choice.finish_reason &&
        !["stop", "tool_calls"].includes(choice.finish_reason)
      )
        throw new Error("incomplete");
      complete ||= !!choice.finish_reason || !!choice.message;
    } else if (protocol === "gemini") {
      const candidate = d.candidates?.[0];
      for (const part of candidate?.content?.parts ?? []) {
        if (!part.thought || part.thoughtSignature) blocks.push(part);
        append(part.text, !!part.thought);
      }
      if (candidate?.finishReason && candidate.finishReason !== "STOP")
        throw new Error("incomplete");
      complete ||= !!candidate?.finishReason;
    } else if (protocol === "anthropic") {
      if (Array.isArray(d.content)) {
        blocks = d.content;
        for (const block of blocks) {
          if (block.type === "text") append(block.text);
          if (block.type === "thinking") append(block.thinking, true);
        }
        complete = true;
      }
      if (d.type === "content_block_start") {
        if (d.index !== blocks.length) throw new Error("block_index");
        blocks.push(d.content_block);
        append(d.content_block.text);
        append(d.content_block.thinking, true);
      }
      if (d.type === "content_block_delta") {
        const block = blocks[d.index],
          delta = d.delta;
        if (delta.type === "text_delta") {
          block.text = (block.text ?? "") + delta.text;
          append(delta.text);
        }
        if (delta.type === "thinking_delta") {
          block.thinking = (block.thinking ?? "") + delta.thinking;
          append(delta.thinking, true);
        }
        if (delta.type === "signature_delta")
          block.signature = (block.signature ?? "") + delta.signature;
        if (delta.type === "input_json_delta")
          argumentsByIndex.set(
            d.index,
            (argumentsByIndex.get(d.index) ?? "") + delta.partial_json,
          );
      }
      if ((d.stop_reason ?? d.delta?.stop_reason) === "max_tokens")
        throw new Error("incomplete");
      complete ||= d.type === "message_stop";
    } else {
      if (d.type === "response.output_text.delta") append(d.delta);
      if (d.type === "response.reasoning_summary_text.delta")
        append(d.delta, true);
      if (d.type === "response.output_item.done") blocks.push(d.item);
      if (d.type === "response.completed" || Array.isArray(d.output)) {
        const response = d.response ?? d;
        if (response.status && response.status !== "completed")
          throw new Error("incomplete");
        blocks = response.output ?? blocks;
        if (!thinking)
          for (const b of blocks) {
            if (b.type === "reasoning")
              for (const part of b.summary ?? [])
                if (part.type === "summary_text") append(part.text, true);
          }
        if (!text)
          for (const b of blocks) {
            for (const p of b.content ?? [])
              if (p.type === "output_text") append(p.text);
          }
        complete = true;
      }
    }
  }

  function finish(transportComplete = false): Reply {
    if (!complete && !transportComplete) throw new Error("incomplete");
    const calls: Call[] = [];
    for (const [i, b] of blocks.entries()) {
      if (protocol === "openai")
        calls.push({
          id: b.id || `call_${i}`,
          name: b.function.name,
          args: parseArgs(b.function.arguments),
        });
      else if (protocol === "responses" && b.type === "function_call")
        calls.push({
          id: b.call_id,
          name: b.name,
          args: parseArgs(b.arguments),
        });
      else if (protocol === "gemini" && b.functionCall) {
        const { id = "", name, args = {} } = b.functionCall;
        calls.push({ id, name, args });
      } else if (protocol === "anthropic" && b.type === "tool_use") {
        const raw = argumentsByIndex.get(i);
        if (raw) b.input = parseArgs(raw);
        calls.push({ id: b.id, name: b.name, args: b.input });
      }
    }
    if (
      calls.length > 8 ||
      calls.some(
        (c) =>
          typeof c.name !== "string" ||
          typeof c.id !== "string" ||
          JSON.stringify(c).length > 4096,
      )
    )
      throw new Error("invalid_calls");
    if (!calls.length && !text.trim()) throw new Error("empty_reply");
    if (protocol === "openai") {
      const tool_calls = blocks.map((b, i) => ({ ...b, id: calls[i].id }));
      blocks = [
        {
          role: "assistant",
          content: text || null,
          tool_calls,
        },
      ];
    }
    if (protocol === "responses")
      blocks = blocks.flatMap((b) =>
        b.type !== "reasoning"
          ? [b]
          : b.encrypted_content
            ? [{ ...b, summary: [] }]
            : [],
      );
    if (protocol === "anthropic")
      blocks = blocks.filter((b) => b.type !== "thinking" || !!b.signature);
    return { text, calls, blocks };
  }
  return { frame, finish, snapshot };
}

function parseArgs(s: string): unknown {
  if (!s) return {};
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}
