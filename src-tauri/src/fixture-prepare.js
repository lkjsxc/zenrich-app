// Run in a fresh workspace before opening any Study views.
(async () => {
  const invoke = (cmd, args) => window.__TAURI_INTERNALS__.invoke(cmd, args);
  const start = (kind, token) =>
    invoke("desktop_collection_start", { token, task: { kind } });
  const prepare = async (cached) => {
    // The readiness hint can be absent even with a complete model cache.
    localStorage.removeItem("zenrich.speech-ready");
    const token = crypto.randomUUID();
    await start("prepareSpeech", token);
    for (;;) {
      const status = await invoke("desktop_collection_status", { token });
      if (cached && status.progress?.includes("Downloading pinned"))
        throw new Error("unexpected model download");
      if (!status.running) {
        if (status.error) throw new Error("speech preparation failed");
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    if (!Number(localStorage.getItem("zenrich.speech-ready")))
      throw new Error("no readiness timestamp");
  };
  try {
    await prepare(false);
    window.fixtureColdReady = true;
    await prepare(true);
    try {
      await start("courses", crypto.randomUUID());
    } catch (error) {
      if (String(error).includes("Open ZEN Study")) {
        window.fixturePreparation = "ready";
        return;
      }
    }
    throw new Error("unexpected course access");
  } catch (error) {
    window.fixturePreparation = String(error);
  }
})();
