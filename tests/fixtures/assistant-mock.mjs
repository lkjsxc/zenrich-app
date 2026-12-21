// Development-only scripted OpenAI-compatible provider for `qa.html?chat=mock`.
// Streams thinking, two tool rounds (search, then read the hit) and a cited
// answer slowly enough to watch, steer, queue a follow-up and stop.
// Run: node tests/fixtures/assistant-mock.mjs  (listens on 127.0.0.1:4175)
import { createServer } from "node:http";

const PORT = Number(process.env.PORT ?? 4175);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function frame(res, delta, finish = null) {
  res.write(
    `data: ${JSON.stringify({ choices: [{ delta, finish_reason: finish }] })}\n\n`,
  );
}
async function stream(res, key, text, pace) {
  for (let i = 0; i < text.length; i += 4) {
    if (res.destroyed) return;
    frame(res, { [key]: text.slice(i, i + 4) });
    await sleep(pace);
  }
}
function call(res, name, args) {
  frame(res, {
    tool_calls: [
      {
        id: `call_${name}_${Date.now()}`,
        index: 0,
        type: "function",
        function: { name, arguments: JSON.stringify(args) },
      },
    ],
  });
  frame(res, {}, "tool_calls");
}

createServer(async (req, res) => {
  if (req.method === "OPTIONS") return res.writeHead(204, cors).end();
  let raw = "";
  for await (const chunk of req) raw += chunk;
  const body = JSON.parse(raw || "{}");
  const messages = body.messages ?? [];
  const results = messages.filter((m) => m.role === "tool");
  const users = messages.filter((m) => m.role === "user");
  const question = String(users.at(-1)?.content ?? "").split("\n\nQuoted")[0];
  const slow = /slow|ゆっくり/i.test(JSON.stringify(users));
  const pace = slow ? 120 : 35;
  res.writeHead(200, { ...cors, "Content-Type": "text/event-stream" });
  await sleep(250);
  const tools = Array.isArray(body.tools) && body.tools.length > 0;
  if (tools && results.length === 0) {
    await stream(
      res,
      "reasoning_content",
      "The student is asking about the lecture. I should search the materials for the key term before answering, then read the exact lines.",
      pace / 2,
    );
    await stream(res, "content", "Let me look that up in your lecture. ", pace);
    const term = /transcript|長い/i.test(question) ? "reciprocity" : "consent";
    call(res, "search_materials", { query: term });
  } else if (tools && results.length === 1) {
    const text = String(results[0].content ?? "");
    const id = text.match(/"noteId":"([^"]+)"/)?.[1];
    const line = Number(text.match(/\nL(\d+):/)?.[1] ?? 1);
    await sleep(300);
    call(res, "read_material", {
      noteId: id,
      startLine: Math.max(1, line - 2),
      endLine: line + 4,
    });
  } else {
    const all = results.map((r) => String(r.content ?? "")).join("\n");
    const ref =
      all
        .match(/"ref":"(S\d+)"/g)
        ?.at(-1)
        ?.slice(7, -1) ?? "S1";
    const read = [...all.matchAll(/\nL(\d+):/g)].map((m) => Number(m[1]));
    const from = read.length ? Math.min(...read.slice(1)) : 1;
    const to = read.length ? Math.max(...read) : 1;
    const steer = users.length > 1 ? String(users.at(-1).content) : "";
    const answer =
      (steer && !steer.includes("Quoted")
        ? `Understood — ${steer.slice(0, 60)}.\n\n`
        : "") +
      `**In short:** fieldwork depends on *informed consent* that is renewed as the relationship changes [${ref} L${from}-L${to}].\n\n` +
      `- Explain the purpose of the study before recording [${ref} L${from + 1}].\n` +
      `- Let people withdraw at any time, and say so plainly [${ref} L${to - 1}-L${to}].\n` +
      `- Treat reciprocity as part of the ethics, not a reward [${ref} L1-L2].\n\n` +
      "The last point is my own summary rather than a quote from the lecture [S9 L3].";
    await stream(res, "content", answer, pace);
    frame(res, {}, "stop");
  }
  res.write("data: [DONE]\n\n");
  res.end();
}).listen(PORT, "127.0.0.1", () =>
  console.log(`assistant mock on http://127.0.0.1:${PORT}/v1`),
);
