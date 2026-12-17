// Development-only: `qa.html?desktop` renders the workspace as the desktop
// app does, against a fake native side with one synthetic Study tab. Nothing
// here reaches a university site; the Browser viewport stays a placeholder.
import { SUGGESTED } from "./cards-suggested";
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
  // A fake local AI helper: `&ai=ready` is set up; otherwise Download runs a
  // short simulated runtime and model download.
  const model = "NVIDIA-Nemotron-3.5-Bolt-E4B-UD-Q4_K_XL";
  let ai = {
    state: params.get("ai") === "ready" ? "ready" : "missing",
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
  const localAi = (args: { method: string }) => {
    const { method } = args;
    if (method === "ai-info") return ai;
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
  const replies: Record<string, (args: Args) => unknown> = {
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
