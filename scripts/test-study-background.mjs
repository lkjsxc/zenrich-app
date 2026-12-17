// Run against a built unpacked extension in an isolated profile. Every Study,
// provider and native-helper response is synthetic; no live credentials are used.
import { readFile, mkdtemp, rm, cp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
const { chromium } = await import(
  process.env.ZENRICH_PLAYWRIGHT_PATH || "playwright"
);
const duration = Number(process.env.ZENRICH_QA_DURATION_MS || 610000);
const profile = await mkdtemp(join(tmpdir(), "zenrich-study-qa-"));
const extension = join(profile, "extension");
await cp(resolve(".cache/edge-extension"), extension, { recursive: true });
await cp(
  "tests/fixtures/background-network.js",
  join(extension, "workspace/qa-network.js"),
);
const runtimeHtmlPath = join(extension, "workspace/study-runtime.html");
await writeFile(
  runtimeHtmlPath,
  (await readFile(runtimeHtmlPath, "utf8")).replace(
    "<head>",
    '<head><script src="qa-network.js"></script>',
  ),
);
// Launch a real browser without Playwright's focus/background overrides.
const processHandle = spawn(
  chromium.executablePath(),
  [
    `--user-data-dir=${profile}`,
    "--remote-debugging-port=0",
    "--no-first-run",
    "--no-default-browser-check",
    `--disable-extensions-except=${extension}`,
    `--load-extension=${extension}`,
    "about:blank",
  ],
  { stdio: "ignore" },
);
let debugPort;
const launchDeadline = Date.now() + 30000;
while (!debugPort && Date.now() < launchDeadline) {
  try {
    debugPort = (
      await readFile(join(profile, "DevToolsActivePort"), "utf8")
    ).split("\n")[0];
  } catch {
    await new Promise((r) => setTimeout(r, 100));
  }
}
if (!debugPort) {
  processHandle.kill();
  throw new Error("Test browser did not start.");
}
const connection = await chromium.connectOverCDP(
  `http://127.0.0.1:${debugPort}`,
  { noDefaults: true },
);
const browser = connection.contexts()[0];
const errors = [],
  prompts = [],
  requests = [];
browser.on("page", (p) => p.on("pageerror", (e) => errors.push(e.message)));
let started = 0;
try {
  const fixture = await readFile(
    "tests/fixtures/background-study.html",
    "utf8",
  );
  const script = await readFile("tests/fixtures/background-study.js", "utf8");
  await browser.route("https://**/*", async (route) => {
    const u = new URL(route.request().url());
    requests.push(u.origin + u.pathname);
    const json = (body) =>
      route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(body),
      });
    if (u.hostname === "www.nnn.ed.nico") {
      if (u.pathname === "/background-study.js")
        return route.fulfill({ contentType: "text/javascript", body: script });
      if (u.pathname === "/material-frame")
        return route.fulfill({
          contentType: "text/html",
          body: "<!doctype html><body></body>",
        });
      if (u.pathname === "/reference")
        return route.fulfill({
          contentType: "text/html",
          body: "<article>Attached material: the answer is four. ATTACHMENT_EVIDENCE</article>",
        });
      return route.fulfill({ contentType: "text/html", body: fixture });
    }
    if (u.hostname === "api.nnn.ed.nico") {
      if (u.pathname.includes("/movies/1"))
        return json({
          progress_status: "passed",
          permissions: { section_use: { active: true } },
          videos: [
            { files: { mp4: { url: "https://cdn.nnn.ed.nico/video.mp4" } } },
          ],
          references: [{ content_urls: ["https://www.nnn.ed.nico/reference"] }],
        });
      if (u.pathname.endsWith("/chapters/2"))
        return json({
          chapter: {
            id: 2,
            title: "Synthetic chapter",
            sections: [
              {
                id: 1,
                title: "First lecture",
                resource_type: "movie",
                passed: true,
                content_available: true,
              },
              { id: 2, title: "Short exercise", resource_type: "exercise" },
              {
                id: 3,
                title: "Next lecture",
                resource_type: "movie",
                passed: false,
              },
            ],
          },
        });
      return json({});
    }
    if (u.hostname === "cdn.nnn.ed.nico")
      return route.fulfill({ body: "synthetic video download" });
    if (u.hostname === "openrouter.ai") {
      if (u.pathname.endsWith("/key"))
        return json({ data: { free_model_daily_requests: { remaining: 10 } } });
      if (u.pathname.endsWith("/chat/completions")) {
        const request = route.request().postDataJSON();
        prompts.push(request.messages.at(-1).content);
        return json({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  certain: true,
                  explanation: "Both lecture and attached document say four.",
                  answers: [{ id: "q1", choices: [2], text: "" }],
                }),
              },
            },
          ],
        });
      }
    }
    return route.abort();
  });
  console.log("Synthetic routes installed");
  let worker;
  const workerDeadline = Date.now() + 30000;
  while (!worker && Date.now() < workerDeadline) {
    for (const candidate of browser.serviceWorkers()) {
      if (
        (await candidate
          .evaluate(() => chrome.runtime.getManifest().name)
          .catch(() => "")) === "Zenrich Companion"
      ) {
        worker = candidate;
        break;
      }
    }
    if (!worker) await new Promise((r) => setTimeout(r, 100));
  }
  if (!worker) throw new Error("Zenrich extension worker did not start.");
  console.log("Zenrich background worker connected");
  const extensionId = new URL(worker.url()).hostname;
  // Test double at the native boundary; the production offscreen/runtime/relay,
  // streaming upload, collection checkpoints and prompt builder all run unchanged.
  await worker.evaluate((duration) => {
    globalThis.qaPrompts = [];
    globalThis.qaOcrRegions = 0;
    const ocrJobs = new Map();
    chrome.runtime.onMessage.addListener((m, _sender, reply) => {
      if (m.type === "zenrich.qa-prompt") {
        globalThis.qaPrompts.push(m.prompt);
        reply(true);
      }
    });
    const files = new Map();
    let transcriptionAt = 0;
    chrome.runtime.connectNative = () => {
      const listeners = [],
        closed = [];
      return {
        onMessage: { addListener: (fn) => listeners.push(fn) },
        onDisconnect: { addListener: (fn) => closed.push(fn) },
        disconnect() {},
        postMessage(m) {
          let result = {};
          if (m.method === "hello") result = { protocol: 1 };
          if (m.method === "files")
            result = { files: files.get(m.params.job) || [] };
          if (m.method === "commit-file")
            files.set(m.params.job, [
              ...(files.get(m.params.job) || []),
              m.params.file,
            ]);
          if (m.method === "transcribe") transcriptionAt = Date.now();
          if (m.method === "ocr")
            ocrJobs.set(m.params.job, ++globalThis.qaOcrRegions);
          if (m.method === "status")
            result =
              m.params.job === "prepare" ||
              Date.now() - transcriptionAt >= duration
                ? {
                    state: "done",
                    result: { file: "transcript.md", audio: "audio.wav" },
                  }
                : {
                    state: "running",
                    stage: "Synthetic transcription in background",
                  };
          if (m.method === "read-text")
            result = {
              text: ocrJobs.has(m.params.job)
                ? `OCR_REGION_${ocrJobs.get(m.params.job)}_TAIL`
                : "[00:00–00:02] The lecturer says four. LECTURE_EVIDENCE",
              done: true,
            };
          queueMicrotask(() =>
            listeners.forEach((fn) => fn({ id: m.id, result })),
          );
        },
      };
    };
  }, duration);
  const workspace = await browser.newPage();
  await workspace.goto(
    `chrome-extension://${extensionId}/workspace/index.html#/study`,
  );
  await workspace.waitForFunction(async () =>
    (await indexedDB.databases()).some((d) => d.name === "zenrich-credentials"),
  );
  console.log("Workspace opened");
  await workspace.evaluate(async () => {
    const open = (name) =>
      new Promise((res, rej) => {
        const r = indexedDB.open(name);
        r.onsuccess = () => res(r.result);
        r.onerror = () => rej(r.error);
      });
    const put = (db, table, value) =>
      new Promise((res, rej) => {
        const tx = db.transaction(table, "readwrite");
        tx.objectStore(table).put(value);
        tx.oncomplete = res;
        tx.onerror = () => rej(tx.error);
      });
    const db = await open("zenrich");
    await put(db, "settings", {
      id: "main",
      modules: ["study", "library"],
      theme: "light",
      provider: {
        protocol: "openai",
        baseUrl: "https://openrouter.ai/api/v1",
        model: "test/model:free",
        contextChars: 16000,
        maxTokens: 1200,
        instruction: "",
        freeOnly: true,
      },
    });
    db.close();
    const secrets = await open("zenrich-credentials");
    await put(secrets, "keys", {
      id: "primary",
      base: "https://openrouter.ai/api/v1",
      key: "synthetic-test-key",
      revision: "qa",
    });
    secrets.close();
  });
  const study = await browser.newPage();
  await study.goto("https://www.nnn.ed.nico/courses/1/chapters/2");
  await study.locator("#zenrich-host").count();
  // Shadow-root locators use the actual shipped companion controls.
  await study.getByRole("button", { name: "Zenrich", exact: true }).click();
  await study.getByRole("button", { name: "Study", exact: true }).click();
  await study.locator("#study-scope").selectOption("chapter");
  await worker.evaluate(async () => {
    const tabs = await chrome.tabs.query({ url: "https://www.nnn.ed.nico/*" });
    await chrome.tabs.update(tabs[0].id, { muted: true });
  });
  await study.locator("#study-run").click();
  console.log("Study started");
  await study.waitForFunction(
    () =>
      [...document.querySelectorAll("*")].some((e) =>
        e.shadowRoot
          ?.querySelector("#study-status")
          ?.textContent.includes("Synthetic transcription"),
      ),
    null,
    { timeout: 60000 },
  );
  started = Date.now();
  await workspace.close();
  const other = await browser.newPage();
  await other.goto("about:blank");
  await other.bringToFront();
  // Activation resolves before Chromium necessarily delivers visibilitychange.
  await study.waitForFunction(() => document.hidden, null, { timeout: 10000 });
  assert.equal(
    await study.evaluate(() => document.hidden),
    true,
    "Study must actually be a background tab",
  );
  console.log(
    JSON.stringify({
      stage: "background",
      durationMs: duration,
      workspaceClosed: true,
      studyHidden: true,
    }),
  );
  for (;;) {
    await new Promise((r) => setTimeout(r, 10000));
    const status = await study.evaluate(
      () =>
        [...document.querySelectorAll("*")]
          .map((e) => e.shadowRoot?.querySelector("#study-state")?.textContent)
          .filter(Boolean)[0],
    );
    if (status === "Videos & quizzes processed") break;
    if (Date.now() - started > duration + 180000)
      throw new Error(
        `Timed out: ${status} ${await study.locator("body").innerText()}`,
      );
    if (status?.includes("Paused") || status?.includes("Stopped"))
      throw new Error(
        `Unexpected stop: ${await study.locator("body").innerText()}`,
      );
  }
  assert.equal(await study.locator("#counts").innerText(), "Submissions: 1");
  assert.equal(await study.locator("#watched2").innerText(), "視聴済み");
  prompts.push(...(await worker.evaluate(() => globalThis.qaPrompts)));
  assert.equal(prompts.length, 1);
  assert.ok(
    prompts[0].includes("LECTURE_EVIDENCE") &&
      prompts[0].includes("ATTACHMENT_EVIDENCE"),
  );
  assert.ok(prompts[0].includes("FINAL_HTML_REGION"));
  assert.ok(prompts[0].includes("OCR_REGION_3_TAIL"));
  assert.equal(await worker.evaluate(() => globalThis.qaOcrRegions), 3);
  const reopened = await browser.newPage();
  await reopened.goto(
    `chrome-extension://${extensionId}/workspace/index.html#/study`,
  );
  await reopened
    .getByText("Lecture sources and request text", { exact: true })
    .click();
  await reopened.getByText(/LECTURE_EVIDENCE/).waitFor();
  assert.deepEqual(errors, []);
  console.log(
    JSON.stringify({
      stage: "passed",
      hiddenMs: Date.now() - started,
      submissions: 1,
      prompts: 1,
      bothSourcesIncluded: true,
      htmlEndAndAllImageRegionsIncluded: true,
      nextVideoCompleted: true,
      workspaceReopened: true,
    }),
  );
} catch (error) {
  console.error(error);
  console.error("Page errors:", errors);
  console.error("Requests:", requests);
  for (const page of browser.pages())
    console.error(
      page.url(),
      await page
        .evaluate(() =>
          [...document.querySelectorAll("*")]
            .map(
              (e) => e.shadowRoot?.querySelector("#study-status")?.textContent,
            )
            .filter(Boolean)
            .join("\n"),
        )
        .catch(() => "closed"),
    );
  throw error;
} finally {
  await connection.close();
  processHandle.kill();
  await new Promise((r) =>
    processHandle.exitCode !== null ? r() : processHandle.once("exit", r),
  );
  await rm(profile, { recursive: true, force: true });
}
