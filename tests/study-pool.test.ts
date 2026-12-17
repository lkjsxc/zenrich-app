import { describe, it, expect, vi } from "vitest";
import {
  nextQuotaReset,
  ProviderError,
  setProfileKey,
  profileKey,
} from "../src/ai/providers";
import { retryState, solveWithPool, sleepUntil } from "../src/study/pool";
import {
  isAutomaticFreeProfile,
  newRun,
  type ProviderProfile,
} from "../src/study/model";
import { defaultSettings } from "../src/core/schema";
import type { Quiz, Solution } from "../src/ai/study";
const primary: ProviderProfile = {
  id: "primary",
  label: "OpenRouter",
  provider: {
    ...defaultSettings.provider,
    baseUrl: "https://openrouter.ai/api/v1",
    model: "nvidia/nemotron-3-ultra-550b-a55b:free",
    freeOnly: true,
  },
};
const gemini: ProviderProfile = {
  id: "gemini",
  label: "Gemini free",
  provider: {
    ...defaultSettings.provider,
    protocol: "gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta",
    model: "gemini-3.8-flash",
    freeOnly: false,
  },
  freeTier: { project: "test-unbilled", verifiedAt: 1234 },
};
const quiz: Quiz = {
  title: "Synthetic",
  statement: "2 + 2?",
  questions: [
    { id: "q1", kind: "single", text: "Choose", options: ["3", "4"] },
  ],
};
const answer: Solution = {
  certain: true,
  explanation: "Four",
  answers: [{ id: "q1", choices: [2], text: "" }],
};
const record = () =>
  newRun({
    course: "/courses/1",
    chapters: [],
    originChapter: "/courses/1/chapters/2",
    start: 0,
    scope: "course",
    quizzes: true,
  });
describe("free connection eligibility and memory credentials", () => {
  it("rejects paid routing, other origins, and unverified Google projects", () => {
    expect(isAutomaticFreeProfile(primary)).toBe(true);
    expect(isAutomaticFreeProfile(gemini)).toBe(true);
    expect(isAutomaticFreeProfile({ ...gemini, freeTier: undefined })).toBe(
      false,
    );
    expect(
      isAutomaticFreeProfile({
        ...primary,
        provider: { ...primary.provider, model: "paid/model" },
      }),
    ).toBe(false);
    expect(
      isAutomaticFreeProfile({
        ...primary,
        provider: { ...primary.provider, baseUrl: "https://other.example" },
      }),
    ).toBe(false);
  });
  it("binds independent credentials to each profile and destination", () => {
    setProfileKey("x", primary.provider.baseUrl, "test-x");
    setProfileKey("y", gemini.provider.baseUrl, "test-y");
    expect(profileKey("x", primary.provider.baseUrl)).toBe("test-x");
    expect(profileKey("y", gemini.provider.baseUrl)).toBe("test-y");
    expect(profileKey("x", gemini.provider.baseUrl)).toBe("");
    setProfileKey("x", primary.provider.baseUrl, "");
    setProfileKey("y", gemini.provider.baseUrl, "");
  });
});
describe("quota clocks and bounded retries", () => {
  it.each([
    ["2026-03-08T07:30:00Z", "2026-03-08T08:01:00Z"],
    ["2026-03-08T09:30:00Z", "2026-03-09T07:01:00Z"],
    ["2026-11-01T08:30:00Z", "2026-11-02T08:01:00Z"],
    ["2026-11-01T09:30:00Z", "2026-11-02T08:01:00Z"],
    ["2026-12-31T23:30:00Z", "2027-01-01T08:01:00Z"],
  ])(
    "uses Pacific midnight across DST and year boundaries: %s",
    (now, expected) =>
      expect(
        new Date(nextQuotaReset(Date.parse(now), true)).toISOString(),
      ).toBe(new Date(expected).toISOString()),
  );
  it("uses UTC for OpenRouter and prioritizes server retry hints", () => {
    expect(
      new Date(
        nextQuotaReset(Date.parse("2026-12-31T23:59:00Z")),
      ).toISOString(),
    ).toBe("2027-01-01T00:01:00.000Z");
    expect(
      retryState(
        new ProviderError("busy", 503, "transient", 9999999),
        0,
        1000,
        false,
      ).until,
    ).toBe(9999999);
    const error = new ProviderError("busy", 429, "transient");
    expect(
      [0, 1, 2].map((n) => retryState(error, n, 1000, false).until),
    ).toEqual([61000, 301000, 901000]);
    expect(retryState(error, 3, 1000, false).exhausted).toBe(true);
    expect(() =>
      retryState(new ProviderError("auth", 401, "permanent"), 0, 0, false),
    ).toThrow("auth");
  });
  it("switches to a free fallback after a temporary error without waiting or using a paid model", async () => {
    const solve = vi.fn(async (p) => {
      if (p.id === "primary") throw new ProviderError("busy", 503, "transient");
      return answer;
    });
    const save = vi.fn(async () => {}),
      wait = vi.fn();
    expect(
      await solveWithPool(
        [primary, gemini],
        quiz,
        record(),
        "",
        new AbortController().signal,
        save,
        { solve, quota: async () => true, wait },
      ),
    ).toEqual(answer);
    expect(solve.mock.calls.map(([p]) => p.id)).toEqual(["primary", "gemini"]);
    expect(wait).not.toHaveBeenCalled();
    expect(save.mock.calls.length).toBeGreaterThan(2);
  });
  it("waits through a daily limit and rechecks after reset without resetting attempts", async () => {
    let now = Date.parse("2026-10-25T23:59:00Z"),
      checks = 0;
    const r = record();
    r.checkpoint.attempts = 17;
    const saved: any[] = [];
    const quota = vi.fn(async () => ++checks > 2);
    const solve = vi.fn(async () => answer);
    await solveWithPool(
      [primary],
      quiz,
      r,
      "",
      new AbortController().signal,
      async (s) => {
        saved.push(structuredClone(s));
        if (s.attempt) r.checkpoint.attempts++;
      },
      {
        now: () => now,
        wait: async (until) => {
          now = until;
        },
        quota,
        solve,
      },
    );
    expect(
      saved.some((s) => s.until === Date.parse("2026-10-26T00:01:00Z")),
    ).toBe(true);
    expect(quota).toHaveBeenCalledTimes(3);
    expect(solve).toHaveBeenCalledOnce();
    expect(r.checkpoint.attempts).toBe(18);
  });
  it("does not retry uncertain answers, invalid formats, or authentication errors", async () => {
    for (const error of [
      new Error("Uncertain answer"),
      new Error("Invalid JSON"),
      new ProviderError("Unauthorized", 401, "permanent"),
    ]) {
      const solve = vi.fn(async () => {
        throw error;
      });
      await expect(
        solveWithPool(
          [primary, gemini],
          quiz,
          record(),
          "",
          new AbortController().signal,
          async () => {},
          { solve, quota: async () => true },
        ),
      ).rejects.toThrow(error.message);
      expect(solve).toHaveBeenCalledOnce();
    }
  });
  it("cancels a scheduled resume immediately", async () => {
    const c = new AbortController();
    const wait = sleepUntil(Date.now() + 86400000, c.signal);
    c.abort();
    await expect(wait).rejects.toThrow("Stopped");
  });
});

it("keeps local Study independent of quotas, cooldowns and cloud fallback", async () => {
  const { localProvider } = await import("../src/ai/local");
  const local = { ...primary, provider: localProvider };
  const run = record();
  run.checkpoint.retries.primary = {
    failures: 1,
    until: Date.now() + 10000,
    exhausted: false,
  };
  const solve = vi
    .fn()
    .mockRejectedValue(new ProviderError("offline", 503, "transient"));
  const quota = vi.fn();
  await expect(
    solveWithPool(
      [local, gemini],
      quiz,
      run,
      "private",
      new AbortController().signal,
      async () => {},
      { solve, quota },
    ),
  ).rejects.toThrow("offline");
  expect(solve).toHaveBeenCalledOnce();
  expect(solve.mock.calls[0][0]).toBe(local);
  expect(quota).not.toHaveBeenCalled();
});
