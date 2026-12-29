// Development-only: `qa.html?desktop` renders the workspace as the desktop
// app does, against a fake native side with one synthetic Study tab. Nothing
// here reaches a university site; the Browser viewport stays a placeholder.
import { SUGGESTED } from "./cards-suggested";
import { meaningOf } from "./search-seed";
type Args = Record<string, unknown> | undefined;
const params = new URLSearchParams(location.search);
if (params.has("desktop")) {
  const tab = {
    label: "university-tab-1",
    kind: "tab",
    address: "https://www.nnn.ed.nico/courses/100/chapters/5",
    title: "5. Listening, observation and the ethics of fieldwork",
    loading: false,
    status: "",
    download: null,
    volume: 1,
    muted: false,
  };
  // `&tabs=0` starts with none, `&tabs=2` adds ZEN Portal.
  const portal = {
    ...tab,
    label: "university-tab-2",
    address: "https://portal.zen.ac.jp/uprx/up/pk/pky001/Pky00101.xhtml",
    title: "ZEN Portal — Notices",
  };
  let tabs =
    params.get("tabs") === "0"
      ? []
      : params.get("tabs") === "2"
        ? [tab, portal]
        : [tab];
  let next = 10;
  const page = {
    version: "qa",
    path: "/courses/100/chapters/5",
    course: "/courses/100",
    chapter: "/courses/100/chapters/5",
    courseTitle:
      "Environmental Anthropology — Fieldwork, Communities and the Changing World",
    materialOpen: false,
    items: [
      "Introduction: why we listen",
      "How to record a field interview",
      "Short quiz: interview ethics",
      "Observation in practice",
    ].map((label, index) => ({ label, index, complete: index < 1 })),
    running: false,
  };
  // A fake local AI helper: `&ai=ready` is set up, `&ai=sees` also has the
  // picture download; otherwise Download runs a
  // short simulated runtime and model download.
  const model = "NVIDIA-Nemotron-3.5-Bolt-E4B-UD-Q4_K_XL";
  let ai = {
    state: ["ready", "sees"].includes(params.get("ai") ?? "")
      ? "ready"
      : "missing",
    vision: params.get("ai") === "sees",
    asset: "model",
    bytes: 0,
    total: 0,
    model,
  };
  let started = 0;
  const preparing = () => {
    const t = (Date.now() - started) / 1000;
    if (t < 1)
      return {
        ...ai,
        state: "downloading",
        asset: "runtime",
        bytes: t * 28.9e6,
        total: 28.9e6,
      };
    if (t < 60)
      return {
        ...ai,
        state: "downloading",
        asset: "model",
        bytes: ((t - 1) / 59) * 5060482240,
        total: 5060482240,
      };
    return {
      ...ai,
      state: "ready",
      asset: "model",
      bytes: 5060482240,
      total: 5060482240,
    };
  };
  let embedding = 0;
  const fetching = () => {
    const part = Math.min(1, (Date.now() - embedding) / 5000);
    return {
      ...ai,
      state: part < 1 ? "downloading" : "ready",
      asset: "model",
      bytes: Math.round(part * 639150592),
      total: 639150592,
    };
  };
  const localAi = (args: { method: string }) => {
    const { method } = args;
    if (method === "ai-info") return ai;
    if (method === "ai-models") {
      // A 32 GB computer, with the sizes of local-speech/local_ai.py.
      const model = (
        id: string,
        base: string,
        quant: string,
        gb: number,
        gib: number,
        fit: string,
      ) => ({
        id,
        name: `${base} ${quant}`,
        base,
        quant,
        downloadBytes: gb * 1e9,
        memoryBytes: gib * 1024 ** 3,
        contextTokens: 16384,
        thinks: true,
        vision: id === "nemotron-bolt",
        licence: id === "nemotron-bolt" ? "OpenMDW-1.1" : "Apache-2.0",
        sourceUrl: "https://huggingface.co/unsloth",
        isDefault: id === "nemotron-bolt",
        state: {
          at:
            id === "nemotron-bolt" && ai.state === "ready" ? "ready" : "absent",
        },
        fit,
      });
      return {
        machine: { ramBytes: 31.2 * 1024 ** 3, freeDiskBytes: 210e9 },
        models: [
          model(
            "nemotron-bolt",
            "NVIDIA-Nemotron-3.5-Bolt-E4B",
            "UD-Q4_K_XL",
            5.06,
            8,
            "good",
          ),
          model("qwen35-4b", "Qwen3.5-4B", "Q4_K_M", 2.74, 6, "good"),
          model("qwen4-iq2", "Qwen4-35B-A3B", "UD-IQ2_XS", 24.5, 28, "slow"),
          {
            ...model(
              "qwen4-ja",
              "Qwen4-35B-A3B",
              "IQ3_XXS",
              37.5,
              44,
              "too-big",
            ),
            tunedBy: "satoyon2026",
            tunedFor: "ja-technical-writing",
          },
          model("qwen4-q4", "Qwen4-35B-A3B", "UD-Q4_K_M", 35.2, 40, "too-big"),
        ],
      };
    }
    const { model: wanted, texts } =
      (args as { params?: { model?: string; texts?: string[] } }).params ?? {};
    // Search by meaning: a five-second download, then vectors made of the
    // few subjects the lectures in search-seed.ts talk about.
    if (method === "ai-prepare" && wanted === "qwen3-embedding") {
      embedding = Date.now();
      return { state: "running", progress: fetching() };
    }
    if (method === "status" && embedding) {
      const progress = fetching();
      if (progress.state !== "ready") return { state: "running", progress };
      embedding = 0;
      return { state: "done", result: progress };
    }
    if (method === "ai-embed")
      return { state: "done", result: (texts ?? []).map(meaningOf) };
    if (method === "ai-prepare") {
      started = Date.now();
      return { state: "running", progress: preparing() };
    }
    if (method === "status") {
      const progress = preparing();
      if (progress.state !== "ready") return { state: "running", progress };
      ai = progress;
      return { state: "done", result: progress };
    }
    if (method === "ai-generate") {
      // Card requests get cards quoting whichever pages were sent.
      const { prompt = "", system = "" } =
        (args as { params?: { prompt?: string; system?: string } }).params ??
        {};
      if (system.includes("flashcards")) {
        const blocks = [
          ...prompt.matchAll(/\[(S\d+)\][^\n]*\n([\s\S]*?)(?=\n\n\[S\d+\]|$)/g),
        ];
        const cards = SUGGESTED.flatMap(([front, back, quote]) => {
          const hit = blocks.find((b) => b[2].includes(quote));
          return hit ? [{ front, back, source: hit[1], quote }] : [];
        });
        return { state: "done", result: JSON.stringify({ cards }) };
      }
      return { state: "done", result: "A synthetic local answer [S1]." };
    }
    return { cancelled: true };
  };
  // The HTTP plugin, for the Assistant's loopback mock provider only
  // (`&chat=mock`, tests/fixtures/assistant-mock.mjs). Other hosts fail.
  type Pending = {
    config: {
      method: string;
      url: string;
      headers: [string, string][];
      data: number[] | null;
    };
    abort: AbortController;
    reader?: ReadableStreamDefaultReader<Uint8Array>;
  };
  const http = new Map<number, Pending>();
  let rid = 0;
  const httpReplies: Record<string, (args: Args) => unknown> = {
    "plugin:http|fetch": (args) => {
      const config = (args as { clientConfig: Pending["config"] }).clientConfig;
      if (new URL(config.url).hostname !== "127.0.0.1")
        throw new Error("QA HTTP is limited to 127.0.0.1.");
      http.set(++rid, { config, abort: new AbortController() });
      return rid;
    },
    "plugin:http|fetch_send": async (args) => {
      const id = Number(args?.rid);
      const r = http.get(id)!;
      const response = await fetch(r.config.url, {
        method: r.config.method,
        headers: r.config.headers,
        body: r.config.data ? new Uint8Array(r.config.data) : undefined,
        signal: r.abort.signal,
      });
      r.reader = response.body?.getReader();
      return {
        status: response.status,
        statusText: response.statusText,
        url: response.url,
        headers: [...response.headers.entries()],
        rid: id,
      };
    },
    "plugin:http|fetch_read_body": async (args) => {
      const r = http.get(Number(args?.rid));
      const part = await r?.reader?.read();
      if (!part || part.done) return [1];
      return [...part.value, 0];
    },
    "plugin:http|fetch_cancel": (args) =>
      http.get(Number(args?.rid))?.abort.abort(),
    "plugin:http|fetch_cancel_body": (args) =>
      http.get(Number(args?.rid))?.abort.abort(),
  };
  const replies: Record<string, (args: Args) => unknown> = {
    ...httpReplies,
    desktop_local_ai: (args) => localAi(args as { method: string }),
    browser_views: () => ({ tabs, active: tabs[0]?.label ?? null }),
    browser_open: (args) => {
      const address = String(args?.url ?? "");
      const label = `university-tab-${next++}`;
      tabs = [...tabs, { ...tab, label, address, title: "" }];
      return label;
    },
    browser_action: (args) => {
      if (args?.action === "close")
        tabs = tabs.filter((t) => t.label !== args.label);
      return null;
    },
    browser_volume: (args) => {
      const { target, volume, muted } = args as {
        target: string;
        volume: number;
        muted: boolean | null;
      };
      tabs = tabs.map((t) =>
        target === "all" || target === t.label
          ? { ...t, volume, muted: muted ?? t.muted }
          : t,
      );
      return null;
    },
    study_attach: () => page,
    study_take: () => ({ path: page.path, running: false, events: [] }),
    desktop_collection_supported: () => true,
  };
  let callback = 0;
  Object.assign(window, {
    __TAURI_INTERNALS__: {
      invoke: async (command: string, args: Args) =>
        replies[command]?.(args) ?? null,
      transformCallback: () => ++callback,
      metadata: {
        currentWindow: { label: "main" },
        currentWebview: { label: "main" },
      },
    },
    __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} },
  });
}
