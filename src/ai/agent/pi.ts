import { runAgentLoop, type AgentTool } from "@earendil-works/pi-agent-core";
import {
  createAssistantMessageEventStream,
  type AssistantMessage,
  type JsonObject,
  type Message as PiMessage,
  type Model,
  type UserMessage,
} from "@earendil-works/pi-ai";
import type { Provider } from "../../core/schema";
import type { ChatTurn } from "../chat";
import type { AgentEvent } from "./index";
import { definitions, type ToolResult } from "./materials";
import type { Call, EmitDelta, Message, Reply } from "./protocol";

type Driver = {
  think: boolean;
  signal: AbortSignal;
  provider: Provider;
  seed: ChatTurn[];
  steer: () => string | undefined;
  request: (history: Message[], emit: EmitDelta) => Promise<Reply>;
  execute: (call: Call) => Promise<ToolResult>;
  emit: (event: AgentEvent) => void;
};

const user = (content: string): UserMessage => ({
  role: "user",
  content,
  timestamp: Date.now(),
});
const invalid: ToolResult = {
  text: "invalid_tool_call",
  ranges: [],
  error: "invalid_tool_call",
  truncated: false,
};

function isResult(value: unknown): value is ToolResult {
  return (
    !!value &&
    typeof value === "object" &&
    "ranges" in value &&
    Array.isArray(value.ranges)
  );
}

/** Pi schedules the stream, validates and executes tools, then polls steering.
 * Keep provider-native signed blocks only for the life of this loop. */
export async function runStudyLoop({
  think,
  signal,
  provider,
  seed,
  steer,
  request,
  execute,
  emit,
}: Driver) {
  const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  const model: Model<string> = {
    id: provider.model,
    name: provider.model,
    api: provider.protocol,
    provider: "zenrich",
    baseUrl: provider.baseUrl,
    input: ["text"],
    reasoning: think,
    maxTokens: provider.maxTokens,
    contextWindow: provider.contextChars,
    cost,
  };
  const assistant = (text = ""): AssistantMessage => ({
    role: "assistant",
    api: model.api,
    model: model.id,
    provider: model.provider,
    timestamp: Date.now(),
    content: text ? [{ type: "text", text }] : [],
    stopReason: text ? "stop" : "pending",
    usage: { ...cost, totalTokens: 0, cost: { ...cost, total: 0 } },
  });
  const native = new WeakMap<AssistantMessage, Reply>();
  const history = (messages: PiMessage[]) => {
    const turns: Message[] = [];
    for (const message of messages) {
      if (message.role === "user" && typeof message.content === "string")
        turns.push({ role: "user", text: message.content });
      else if (message.role === "assistant") {
        const reply = native.get(message);
        if (reply?.calls.length) turns.push({ reply, results: [] });
        else
          turns.push({
            role: "assistant",
            text: message.content
              .map((c) => (c.type === "text" ? c.text : ""))
              .join(""),
          });
      } else if (message.role === "toolResult") {
        const exchange = turns.at(-1);
        if (!exchange || !("results" in exchange))
          throw new Error("tool_order");
        const text = message.content[0];
        exchange.results.push(
          message.isError && !isResult(message.details)
            ? invalid.text
            : text?.type === "text"
              ? text.text
              : "",
        );
      }
    }
    return turns;
  };
  const tools: AgentTool<object, ToolResult>[] = definitions.map((def) => ({
    ...def,
    label: def.name,
    async execute(id, args) {
      const result = await execute({ id, name: def.name, args });
      return {
        content: [
          {
            type: "text",
            text: result.text + (result.truncated ? "\n[truncated]" : ""),
          },
        ],
        details: result,
        isError: !!result.error,
      };
    },
  }));
  let step = -1;
  let activeCall: Call | undefined;
  let failure: unknown;
  const messages = await runAgentLoop(
    [user(seed.at(-1)!.text)],
    {
      messages: seed
        .slice(0, -1)
        .map((turn) =>
          turn.role === "user" ? user(turn.text) : assistant(turn.text),
        ),
      tools,
    },
    {
      model,
      toolExecution: "sequential",
      convertToLlm: (messages) => messages,
      getSteeringMessages: async () => {
        const correction = step < 8 ? steer() : undefined;
        return correction ? [user(correction)] : [];
      },
    },
    (event) => {
      signal.throwIfAborted();
      if (event.type === "turn_start") step++;
      if (event.type === "message_update") {
        const { assistantMessageEvent: d } = event;
        if (d.type === "text_delta" || d.type === "thinking_delta")
          emit({ type: d.type, delta: d.delta, step });
      }
      if (event.type === "tool_execution_start") {
        activeCall = {
          id: event.toolCallId,
          name: event.toolName,
          args: event.args,
        };
        emit({ type: "tool_start", call: activeCall, automatic: false });
      }
      if (event.type === "tool_execution_end" && activeCall) {
        const result = isResult(event.result.details)
          ? event.result.details
          : invalid;
        emit({ type: "tool_end", call: activeCall, automatic: false, result });
        activeCall = undefined;
      }
    },
    signal,
    (_, context) => {
      const stream = createAssistantMessageEventStream();
      const partial = assistant();
      stream.push({ type: "start", partial });
      async function produce() {
        const reply = await request(history(context.messages), (delta) => {
          const last = partial.content.at(-1);
          if (delta.type === "text_delta") {
            if (last?.type === "text") last.text += delta.delta;
            else partial.content.push({ type: "text", text: delta.delta });
          } else {
            if (last?.type === "thinking") last.thinking += delta.delta;
            else
              partial.content.push({ type: "thinking", thinking: delta.delta });
          }
          stream.push({
            ...delta,
            contentIndex: partial.content.length - 1,
            partial,
          });
        });
        for (const [i, call] of reply.calls.entries()) {
          const valid =
            call.args !== null &&
            typeof call.args === "object" &&
            !Array.isArray(call.args);
          partial.content.push({
            type: "toolCall",
            name: call.name,
            id: call.id || `pi_${step}_${i}`,
            arguments: valid ? (call.args as JsonObject) : {},
            ...(!valid ? { argumentsError: invalid.text } : {}),
          });
        }
        native.set(partial, reply);
        partial.stopReason = reply.calls.length ? "toolUse" : "stop";
        stream.push({
          type: "done",
          reason: partial.stopReason,
          message: partial,
        });
      }
      void produce().catch((error) => {
        failure = error;
        partial.stopReason = signal.aborted ? "aborted" : "error";
        partial.errorMessage = partial.stopReason;
        stream.push({
          type: "error",
          reason: partial.stopReason,
          error: partial,
        });
      });
      return stream;
    },
  );
  signal.throwIfAborted();
  if (failure) throw failure;
  const last = messages.at(-1);
  const final = last?.role === "assistant" ? native.get(last) : undefined;
  if (!final || final.calls.length) throw new Error("incomplete");
  return final.text;
}
