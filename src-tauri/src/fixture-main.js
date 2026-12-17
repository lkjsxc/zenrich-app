(async () => {
  try {
    const invoke = (command, args) => window.__TAURI_INTERNALS__.invoke(command, args);
    const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
    // Wait for the real workspace to open and migrate its own database.
    // An early plain IndexedDB open can otherwise create an empty database
    // (and a live connection can block Dexie's upgrade).
    let database;
    for (let i = 0; i < 150 && !database; ++i) {
      database = await new Promise(resolve => {
        const req = indexedDB.open("zenrich");
        req.onupgradeneeded = () => req.transaction.abort();
        req.onerror = () => resolve(null);
        req.onsuccess = () => {
          const candidate = req.result;
          if (["notes", "courseArchives", "archiveJobs"].every(name => candidate.objectStoreNames.contains(name))) {
            resolve(candidate);
          } else {
            candidate.close();
            resolve(null);
          }
        };
      });
      if (!database) await sleep(100);
    }
    if (!database) throw new Error("workspace DB schema unavailable");
    const get = (table, key) => new Promise((resolve, reject) => {
      const req = database.transaction(table).objectStore(table).get(key);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(new Error("workspace record read failed"));
    });
    const put = (table, value) => new Promise((resolve, reject) => {
      const tx = database.transaction(table, "readwrite");
      tx.objectStore(table).put(value);
      tx.oncomplete = resolve;
      tx.onerror = () => reject(new Error("workspace record write failed"));
    });
    await put("notes", {id: "legacy-fixture-note", title: "Legacy note", body: "0.6.3 record", course: "", kind: "note", sourceUrl: "", pinned: true, createdAt: 1, updatedAt: 1});
    const task = async (task) => {
      const token = crypto.randomUUID();
      await invoke("desktop_collection_start", {token, task});
      const timeout = FIXTURE_LECTURE && task.kind === "collect" ? 25 * 60 : 45;
      for (let i = 0; i < timeout * 4; ++i) {
        const status = await invoke("desktop_collection_status", {token});
        if (!status.running) {
          if (status.error) throw new Error(status.error);
          return status.archiveId;
        }
        await sleep(250);
      }
      throw new Error("collection timeout");
    };
    const archiveId = await task({kind:"discover", course:"42"});
    const discovered = await get("courseArchives", archiveId);
    if (!discovered || !discovered.items.some(x => x.selected)) throw new Error("no discovered material");
    await sleep(500);
    const started = performance.now();
    await task({kind:"collect", id:archiveId});
    const collectionMs = Math.round(performance.now() - started);
    const archive = await get("courseArchives", archiveId);
    const job = await get("archiveJobs", archiveId);
    const legacy = await get("notes", "legacy-fixture-note");
    if (!legacy?.pinned || legacy.body !== "0.6.3 record") throw new Error("legacy data changed");
    const handout = archive.items.find(x => x.kind === "document");
    if (job?.status !== "done" || handout?.status !== "done" || !handout.text.includes("Synthetic fixture handout"))
      throw new Error("no collected handout: " + job?.message);
    if (FIXTURE_LECTURE) {
      const audio = archive.items.find(x => x.kind === "audio");
      if (audio?.status !== "done" || !audio.files.some(path => path.endsWith("/audio.wav")))
        throw new Error("lecture missing: " + (audio?.error ?? job.message));
      const note = await get("notes", audio.noteId);
      if (note?.kind !== "transcript" || note.body !== audio.text || !/^\[00:00–\d+:\d+\] \S/.test(audio.text))
        throw new Error("timestamped Library transcript missing");
    }
    if (JSON.stringify({archive,job}).includes("FIXTURE_SIGNED_MARKER")) throw new Error("signed address leaked");
    // Transcripts as you go: re-reading the course keeps the same collection
    // and its finished text, and collects nothing twice.
    await sleep(500);
    const followed = await task({kind:"follow", course:"42"});
    if (followed !== archiveId) throw new Error("follow used another collection");
    const after = await get("courseArchives", archiveId);
    if (JSON.stringify(after.items.map(x => [x.id, x.status, x.text])) !== JSON.stringify(archive.items.map(x => [x.id, x.status, x.text]))) throw new Error("follow changed finished items");
    // The collector accepts the transcription and deadline tasks.
    let removed = "";
    try { await task({kind:"transcribe", note:"missing-note"}); } catch (e) { removed = e.message; }
    if (!removed.includes("recording was removed")) throw new Error("transcribe task: " + removed);
    let deadlines = "ok";
    try { await task({kind:"deadlines"}); } catch (e) { deadlines = e.message; }
    if (/Invalid collection task/.test(deadlines)) throw new Error("deadlines task refused");
    window.fixtureResult = {ok:true, collectionMs, archive:archive.items.map(x => ({kind:x.kind,status:x.status})), legacyPreserved:true, followed:true, transcribe:removed, deadlines};
  } catch (e) {
    window.fixtureResult = {ok:false,error:String(e).replace(/https?:\/\/[^\s]+/g,"[address]")};
  }
})();
