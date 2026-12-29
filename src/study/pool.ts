import { enqueueJob, jobSignal } from "../ai/queue";
import { isLocalProvider } from "../ai/local-provider";
import type { Picture } from "../ai/pictures";
import { solveQuiz, type Quiz, type Solution } from "../ai/study";
import {
  nextQuotaReset,
  profileKey,
  ProviderError,
  transport,
} from "../ai/providers";
import {
  isAutomaticFreeProfile,
  type ProviderProfile,
  type RunCheckpoint,
  type RunRecord,
} from "./model";
export const RETRY_DELAYS = [60000, 300000, 900000];
export function retryState(
  error: ProviderError,
  failures: number,
  now: number,
  gemini: boolean,
) {
  if (error.kind === "permanent") throw error;
  if (error.kind === "daily")
    return {
      failures: 0,
      until: Math.max(error.retryAt, nextQuotaReset(now, gemini)),
      exhausted: false,
    };
  const count = failures + 1;
  return {
    failures: count,
    until:
      error.retryAt > now
        ? error.retryAt
        : count <= 3
          ? now + RETRY_DELAYS[count - 1]
          : nextQuotaReset(now, gemini),
    exhausted: count > 3,
  };
}
export function sleepUntil(until: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(new Error("Stopped."));
    const abort = () => {
      clearTimeout(timer);
      reject(new Error("Stopped."));
    };
    const timer = setTimeout(
      () => {
        signal.removeEventListener("abort", abort);
        resolve();
      },
      Math.max(0, Math.min(until - Date.now(), 2147483647)),
    );
    signal.addEventListener("abort", abort, { once: true });
  });
}
type State = {
  retries: RunCheckpoint["retries"];
  message: string;
  until?: number;
  attempt?: boolean;
};
export type PoolDependencies = {
  now: () => number;
  wait: typeof sleepUntil;
  solve: (
    profile: ProviderProfile,
    quiz: Quiz,
    context: string,
    signal: AbortSignal,
    pictures?: Picture[],
  ) => Promise<Solution>;
  quota: (profile: ProviderProfile, signal: AbortSignal) => Promise<boolean>;
};
const defaults: PoolDependencies = {
  now: Date.now,
  wait: sleepUntil,
  solve: (p, q, context, signal, pictures) =>
    solveQuiz(
      p.provider,
      q,
      context,
      signal,
      isLocalProvider(p.provider)
        ? undefined
        : profileKey(p.id, p.provider.baseUrl),
      pictures,
    ),
  quota: async (p, signal) => {
    if (
      p.provider.baseUrl.replace(/\/$/, "") !== "https://openrouter.ai/api/v1"
    )
      return true;
    const response = await transport("https://openrouter.ai/api/v1/key", {
      headers: {
        Authorization: `Bearer ${profileKey(p.id, p.provider.baseUrl)}`,
      },
      credentials: "omit",
      redirect: "error",
      signal,
    });
    if ([401, 403].includes(response.status))
      throw new ProviderError(
        "OpenRouter authentication failed. Re-enter the key.",
        response.status,
        "permanent",
      );
    if (!response.ok) return true;
    const quota = (await response.json())?.data?.free_model_daily_requests;
    return typeof quota?.remaining !== "number" || quota.remaining > 0;
  },
};
export async function solveWithPool(
  profiles: ProviderProfile[],
  quiz: Quiz,
  record: RunRecord,
  context: string,
  signal: AbortSignal,
  save: (state: State) => Promise<unknown>,
  overrides: Partial<PoolDependencies> & {
    /** Fail instead of waiting when every connection is cooling down. */
    noWait?: boolean;
    pictures?: Picture[];
  } = {},
) {
  if (!profiles.length || profiles.some((p) => !isAutomaticFreeProfile(p)))
    throw new Error(
      "Automatic fallback requires verified free connections only.",
    );
  if (isLocalProvider(profiles[0].provider)) {
    return enqueueJob(
      { key: "quiz", lane: "local", kind: "quiz" },
      signal,
      async (signal) => {
        signal.throwIfAborted();
        await save({
          retries: record.checkpoint.retries,
          attempt: true,
          message: profiles[0].provider.model,
        });
        const result = await (overrides.solve ?? defaults.solve)(
          profiles[0],
          quiz,
          context,
          signal,
          overrides.pictures,
        );
        signal.throwIfAborted();
        return result;
      },
    );
  }
  const deps = { ...defaults, ...overrides },
    retries = structuredClone(record.checkpoint.retries);
  const quotaChecked = new Set<string>();
  while (true) {
    if (signal.aborted) throw new Error("Stopped.");
    const now = deps.now();
    const available = profiles.filter(
      (p) => !retries[p.id] || retries[p.id].until <= now,
    );
    if (!available.length) {
      const until = Math.min(...profiles.map((p) => retries[p.id].until));
      if (overrides.noWait) {
        await save({
          retries,
          message: "Every free connection is cooling down.",
        });
        throw new ProviderError(
          `Every free connection is cooling down until ${new Date(until).toLocaleString()}.`,
          429,
          "transient",
          until,
        );
      }
      await save({
        retries,
        until,
        message: `Free connections are cooling down. Automatic retry at ${new Date(until).toLocaleString()}. Keep the Study tab open; the Zenrich workspace may be closed. Stop cancels this wait.`,
      });
      await deps.wait(until, signal);
      continue;
    }
    for (const p of available) {
      const prior = retries[p.id];
      if (prior?.exhausted && prior.until <= now)
        retries[p.id] = { failures: 0, until: 0, exhausted: false };
      let timeout: AbortSignal | undefined;
      try {
        return await enqueueJob(
          { key: "quiz", kind: "quiz", lane: "online" },
          signal,
          async (signal) => {
            timeout = AbortSignal.timeout(120000);
            const attemptSignal = jobSignal(signal, timeout);
            if (!quotaChecked.has(p.id) || prior?.until) {
              if (!(await deps.quota(p, attemptSignal)))
                throw new ProviderError(
                  `${p.label}: daily free allowance used.`,
                  429,
                  "daily",
                );
              quotaChecked.add(p.id);
            }
            await save({
              retries,
              attempt: true,
              message: `Solving with ${p.label} · ${p.provider.model}`,
            });
            const result = await deps.solve(
              p,
              quiz,
              context,
              attemptSignal,
              overrides.pictures,
            );
            if (signal.aborted) throw new Error("Stopped.");
            await save({
              retries,
              message: `Answer received from ${p.label}. Checking the official page…`,
            });
            return result;
          },
        );
      } catch (error) {
        if (signal.aborted) throw new Error("Stopped.");
        let classified = error;
        if (timeout?.aborted)
          classified = new ProviderError("Provider timed out.", 0, "transient");
        if (
          !(classified instanceof ProviderError) ||
          classified.kind === "permanent"
        )
          throw classified;
        if (classified.status === 429 && !(await deps.quota(p, signal)))
          classified = new ProviderError(
            "Daily free allowance used.",
            429,
            "daily",
            classified.retryAt,
          );
        const e = classified as ProviderError;
        retries[p.id] = retryState(
          e,
          retries[p.id]?.failures ?? 0,
          deps.now(),
          p.provider.protocol === "gemini",
        );
        await save({
          retries,
          message: `${p.label}: ${e.message} Trying another available free connection.`,
        });
      }
    }
  }
}
