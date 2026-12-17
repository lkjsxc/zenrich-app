// Opt-in (ZENRICH_FIXTURE_SPEECH): a real local transcription through the
// desktop collector, as the Transcripts page starts it. `SPEECH_HEX` is
// prepended by fixture.rs.
(async () => {
  try {
    const invoke = (command, args) =>
      window.__TAURI_INTERNALS__.invoke(command, args);
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const bytes = new Uint8Array(SPEECH_HEX.length / 2);
    for (let i = 0; i < bytes.length; ++i)
      bytes[i] = parseInt(SPEECH_HEX.substr(i * 2, 2), 16);
    const database = await new Promise((resolve, reject) => {
      const req = indexedDB.open("zenrich");
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(new Error("workspace DB unavailable"));
    });
    const tx = (tables, mode, work) =>
      new Promise((resolve, reject) => {
        const t = database.transaction(tables, mode);
        const out = work(t);
        t.oncomplete = () => resolve(out.result);
        t.onerror = () => reject(new Error("workspace record failed"));
      });
    const id = crypto.randomUUID(),
      mediaId = crypto.randomUUID();
    const now = Date.now();
    await tx(["notes", "media"], "readwrite", (t) => {
      t.objectStore("media").put({
        id: mediaId,
        name: "speech.wav",
        type: "audio/wav",
        blob: new Blob([bytes], { type: "audio/wav" }),
      });
      return t
        .objectStore("notes")
        .put({
          id,
          title: "Fixture speech",
          body: "",
          course: "Fixture",
          kind: "lecture",
          sourceUrl: "",
          pinned: false,
          mediaId,
          createdAt: now,
          updatedAt: now,
        });
    });
    const token = crypto.randomUUID();
    const started = Date.now();
    await invoke("desktop_collection_start", {
      token,
      task: { kind: "transcribe", note: id },
    });
    const stages = [];
    for (;;) {
      const status = await invoke("desktop_collection_status", { token });
      if (status.progress && stages.at(-1) !== status.progress)
        stages.push(status.progress.slice(0, 80));
      if (!status.running) {
        if (status.error)
          throw new Error(
            status.error + " after " + stages.slice(-3).join(" | "),
          );
        break;
      }
      if (Date.now() - started > 25 * 60 * 1000)
        throw new Error("transcription timeout");
      await sleep(1000);
    }
    const job = await tx(["transcriptionJobs"], "readonly", (t) =>
      t.objectStore("transcriptionJobs").get(id),
    );
    const transcript =
      job &&
      (await tx(["notes"], "readonly", (t) =>
        t.objectStore("notes").get(job.transcriptId),
      ));
    if (
      !job?.complete ||
      transcript?.kind !== "transcript" ||
      !transcript.body.trim()
    )
      throw new Error("no transcript saved");
    window.fixtureTranscript = {
      ok: true,
      seconds: Math.round((Date.now() - started) / 1000),
      title: transcript.title,
      text: transcript.body.slice(0, 300),
      stages: stages.slice(0, 12),
    };
  } catch (e) {
    window.fixtureTranscript = {
      ok: false,
      error: String(e).replace(/https?:\/\/[^\s]+/g, "[address]"),
    };
  }
})();
