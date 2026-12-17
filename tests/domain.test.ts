import { describe, it, expect } from "vitest";
import {
  reviewCard,
  pendingTasks,
  calendarFile,
  safeUrl,
  chunks,
  lexicalSearch,
} from "../src/core/domain";
import { backupSchema, captureSchema, taskSchema } from "../src/core/schema";
import {
  providerRequest,
  extractAnswer,
  endpoint,
  setApiKey,
  generate,
} from "../src/ai/providers";
import { defaultSettings } from "../src/core/schema";
describe("planner and retention", () => {
  it("folds long Japanese calendar lines by bytes and neutralizes carriage returns", () => {
    const output = calendarFile([
      {
        id: "1",
        title: "日本語".repeat(70) + "\rBEGIN:OTHER",
        course: "",
        due: "2026-11-01",
        done: false,
        createdAt: 0,
      },
    ]);
    expect(
      output
        .split("\r\n")
        .every((line) => new TextEncoder().encode(line).length <= 75),
    ).toBe(true);
    expect(output.replace(/\r\n /g, "")).toContain("\\nBEGIN:OTHER");
    expect(output).not.toContain("\rBEGIN:OTHER");
  });
  it("refuses to send a session key after the provider changes in another tab", async () => {
    setApiKey("private-test-key", "https://first.example/v1");
    try {
      await expect(
        generate(
          {
            ...defaultSettings.provider,
            baseUrl: "https://second.example/v1",
            model: "test",
          },
          "question",
          new AbortController().signal,
        ),
      ).rejects.toThrow("provider changed");
    } finally {
      setApiKey("");
    }
  });
  it("sorts dated tasks before undated tasks and excludes finished work", () => {
    const base = { course: "", createdAt: 1, done: false, title: "A" };
    expect(
      pendingTasks([
        { ...base, id: "a", due: "" },
        { ...base, id: "b", due: "2026-10-26" },
        { ...base, id: "c", due: "2026-10-25", done: true },
      ]).map((t) => t.id),
    ).toEqual(["b", "a"]);
  });
  it("rejects impossible dates in portable data", () => {
    expect(
      taskSchema.safeParse({
        id: "a",
        title: "A",
        course: "",
        createdAt: 1,
        done: false,
        due: "2026-02-31",
      }).success,
    ).toBe(false);
  });
  it("schedules review based on rating without negative or unbounded intervals", () => {
    const c = {
      id: "a",
      front: "Why?",
      back: "Because.",
      course: "",
      due: 0,
      interval: 4,
      reviews: 2,
    };
    expect(reviewCard(c, "again", 1000).due).toBe(601000);
    expect(reviewCard(c, "good", 0).interval).toBeGreaterThan(c.interval);
    expect(reviewCard({ ...c, interval: 3000 }, "easy", 0).interval).toBe(3650);
  });
  it("exports all-day deadlines, escaping text to prevent calendar injection", () => {
    const ics = calendarFile([
      {
        id: "a",
        title: "Read, think; write\nEND:VEVENT",
        course: "Test",
        due: "2026-10-25",
        done: false,
        createdAt: 0,
      },
    ]);
    expect(ics).toContain("DTSTART;VALUE=DATE:20261025");
    expect(ics).toContain("SUMMARY:Read\\, think\\; write\\nEND:VEVENT");
    expect(ics.split("\r\n").filter((l) => l === "END:VEVENT")).toHaveLength(1);
  });
});
describe("content boundaries", () => {
  it("never opens executable or credential-bearing source URLs", () => {
    expect(safeUrl("javascript:alert(1)")).toBe("");
    expect(safeUrl("https://user:secret@example.com")).toBe("");
    expect(safeUrl("https://portal.zen.ac.jp/")).toBe(
      "https://portal.zen.ac.jp/",
    );
  });
  it("searches Japanese and English without requiring an AI service", () => {
    const n = {
      id: "a",
      title: "文化人類学",
      body: "Culture and everyday life",
      course: "Anthropology",
      kind: "note" as const,
      sourceUrl: "",
      createdAt: 0,
      updatedAt: 0,
      pinned: false,
    };
    expect(lexicalSearch([n], "文化")).toHaveLength(1);
    expect(lexicalSearch([n], "culture")).toHaveLength(1);
    expect(lexicalSearch([n], "missing")).toHaveLength(0);
  });
  it("retains overlapping evidence without an extra duplicate final chunk", () => {
    const c = chunks("a".repeat(1850));
    expect(c.map((x) => x.length)).toEqual([1000, 1000]);
    expect(chunks("")).toEqual([]);
  });
  it("accepts explicit portable captures and rejects malformed workspaces", () => {
    expect(
      captureSchema.safeParse({
        format: "zenrich-capture",
        version: 1,
        title: "Reading",
        text: "Hello",
        url: "https://example.org",
        capturedAt: 1,
        site: "portal",
        deadline: "2026-11-01",
      }).success,
    ).toBe(true);
    expect(
      backupSchema.safeParse({ format: "zenrich", version: 999, notes: [] })
        .success,
    ).toBe(false);
  });
});
describe("provider routing", () => {
  it("puts keys only in headers, supports custom endpoints, and applies output limits", () => {
    const r = providerRequest(
      {
        ...defaultSettings.provider,
        model: "my-model",
        baseUrl: "https://example.org/api/v1",
      },
      "question",
      "test-only-key",
    );
    expect(r.url).toBe("https://example.org/api/v1/chat/completions");
    expect(r.headers.Authorization).toBe("Bearer test-only-key");
    expect(JSON.stringify(r.body)).not.toContain("test-only-key");
    expect(r.body).toMatchObject({ max_tokens: 1200, model: "my-model" });
  });
  it("disables Responses storage and does not send tool capabilities", () => {
    const r = providerRequest(
      { ...defaultSettings.provider, protocol: "responses", model: "model" },
      "question",
      "key",
    );
    expect(r.body).toMatchObject({ store: false, max_output_tokens: 1200 });
    expect(r.body).not.toHaveProperty("tools");
  });
  it("uses Gemini header authentication without leaking keys in URLs", () => {
    const r = providerRequest(
      {
        ...defaultSettings.provider,
        protocol: "gemini",
        baseUrl: "https://generativelanguage.googleapis.com/v1beta",
        model: "models/model",
      },
      "q",
      "secret",
    );
    expect(r.url).toBe(
      "https://generativelanguage.googleapis.com/v1beta/models/model:generateContent",
    );
    expect(r.headers["x-goog-api-key"]).toBe("secret");
  });
  it("extracts text for all four protocols and rejects empty provider output", () => {
    expect(
      extractAnswer(
        { output: [{ content: [{ type: "output_text", text: "A" }] }] },
        "responses",
      ),
    ).toBe("A");
    expect(
      extractAnswer({ choices: [{ message: { content: "B" } }] }, "openai"),
    ).toBe("B");
    expect(
      extractAnswer({ content: [{ type: "text", text: "C" }] }, "anthropic"),
    ).toBe("C");
    expect(
      extractAnswer(
        {
          candidates: [
            {
              content: {
                parts: [{ text: "private", thought: true }, { text: "D" }],
              },
            },
          ],
        },
        "gemini",
      ),
    ).toBe("D");
    expect(() => extractAnswer({}, "openai")).toThrow("no answer");
  });
  it("limits insecure endpoints to loopback and rejects credentials and query secrets", () => {
    expect(endpoint("http://127.0.0.1:8000/v1/")).toBe(
      "http://127.0.0.1:8000/v1",
    );
    for (const url of [
      "http://example.org",
      "https://u:p@example.org",
      "https://example.org?key=secret",
      "file:///etc/passwd",
    ])
      expect(() => endpoint(url)).toThrow();
  });
});
