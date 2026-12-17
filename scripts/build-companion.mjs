import { build } from "esbuild";
import { mkdir, writeFile, readFile, cp, readdir, rm } from "node:fs/promises";
import { zipSync } from "fflate";
const { version } = JSON.parse(
  await readFile(new URL("../package.json", import.meta.url), "utf8"),
);
const out = "dist/companion";
await mkdir(out, { recursive: true });
const legalFiles = ["LICENSE", "NOTICE", "THIRD_PARTY_NOTICES.md"];
for (const file of legalFiles) await cp(file, `dist/${file}`);
const result = await build({
  entryPoints: ["companion/content.ts"],
  bundle: true,
  format: "iife",
  minify: true,
  write: false,
  target: "es2022",
});
const code = result.outputFiles[0].text;
const meta = `// ==UserScript==\n// @name Zenrich Companion\n// @namespace https://github.com/lkjsxc/zenrich-app\n// @version ${version}\n// @description Capture passages and deadlines without changing university requests.\n// @match https://www.nnn.ed.nico/*\n// @match https://nnn.ed.nico/*\n// @match https://portal.zen.ac.jp/*\n// @grant none\n// @run-at document-idle\n// @license Apache-2.0\n// ==/UserScript==\n`;
const notice = await readFile("NOTICE", "utf8");
const license = await readFile("LICENSE", "utf8");
await writeFile(`${out}/zenrich.user.js`, `${meta}/*\n${notice}\n${license}*/\n${code}`);
const ext = ".cache/edge-extension";
await rm(ext, { recursive: true, force: true });
await mkdir(ext, { recursive: true });
await writeFile(`${ext}/content.js`, code);
await build({
  entryPoints: ["companion/background.ts"],
  bundle: true,
  format: "esm",
  minify: true,
  outfile: `${ext}/background.js`,
  target: "es2022",
});
for (const name of await readdir("dist"))
  if (
    name !== "companion" &&
    name !== "sw.js" &&
    !name.startsWith("workbox-") &&
    name !== "registerSW.js"
  )
    await cp(`dist/${name}`, `${ext}/workspace/${name}`, { recursive: true });
// Extension pages are already installed offline. Do not register a web service worker there.
await mkdir(`${ext}/workspace/companion`, { recursive: true });
await cp(
  `${out}/zenrich.user.js`,
  `${ext}/workspace/companion/zenrich.user.js`,
);
const html = await readFile(`${ext}/workspace/index.html`, "utf8");
await writeFile(
  `${ext}/workspace/index.html`,
  html.replace(/<script[^>]+registerSW\.js[^>]*><\/script>/g, ""),
);
await writeFile(
  `${ext}/manifest.json`,
  JSON.stringify(
    {
      manifest_version: 3,
      name: "Zenrich Companion",
      version,
      description:
        "Your private study workspace and a companion for ZEN Study and Portal.",
      permissions: ["nativeMessaging", "offscreen", "storage"],
      host_permissions: ["https://*.nnn.ed.nico/*", "https://nnn.ed.nico/*"],
      background: { service_worker: "background.js", type: "module" },
      action: { default_popup: "popup.html" },
      content_scripts: [
        {
          matches: [
            "https://www.nnn.ed.nico/*",
            "https://nnn.ed.nico/*",
            "https://portal.zen.ac.jp/*",
          ],
          js: ["content.js"],
          run_at: "document_idle",
        },
      ],
      content_security_policy: {
        extension_pages:
          "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'",
      },
    },
    null,
    2,
  ),
);
await writeFile(
  `${ext}/popup.html`,
  '<!doctype html><html lang="en"><head><meta charset="utf-8"><link rel="stylesheet" href="popup.css"><title>Zenrich</title></head><body><h1>zenrich.</h1><p>Your learning workspace.</p><a href="workspace/index.html" target="_blank">Open your workspace →</a><p>On ZEN Study and Portal, use the floating Zenrich button to save selected passages directly here.</p></body></html>',
);
await writeFile(
  `${ext}/popup.css`,
  "body{width:270px;padding:22px;background:#f7f8fa;color:#245ac4;font:13px system-ui}h1{font-size:28px;margin:0}p{line-height:1.7;color:#596779}a{display:block;background:#245ac4;color:#ffffff;padding:13px;border-radius:9px;text-decoration:none;margin:20px 0}",
);
for (const file of legalFiles) await cp(file, `${ext}/${file}`);
const files = {};
async function walk(dir, prefix = "") {
  for (const e of await readdir(dir, { withFileTypes: true })) {
    if (e.isDirectory()) await walk(`${dir}/${e.name}`, prefix + e.name + "/");
    else
      files[prefix + e.name] = new Uint8Array(
        await readFile(`${dir}/${e.name}`),
      );
  }
}
await walk(ext);
await writeFile(`${out}/zenrich-extension.zip`, zipSync(files, { level: 6 }));
console.log("Built userscript and self-contained Edge extension.");
await cp("tests/fixtures/companion.html", `${out}/fixture.html`);
await cp("tests/fixtures/study.html", `${out}/study.html`);
await cp("tests/fixtures/study-material.html", `${out}/study-material.html`);
await build({
  entryPoints: ["tests/fixtures/study.ts"],
  bundle: true,
  format: "iife",
  outfile: `${out}/study-fixture.js`,
  target: "es2022",
});
// The same synthetic page without a page-world runner, for the desktop
// fixture (tests/desktop-fixture), whose runner lives in an isolated world.
await build({
  entryPoints: ["tests/fixtures/study-page.ts"],
  bundle: true,
  format: "iife",
  outfile: `${out}/study-page.js`,
  target: "es2022",
});
// The desktop app evaluates this in an isolated world of a university tab
// (src-tauri/src/browser/study.rs embeds it); it is not a web asset.
await mkdir(".cache/desktop", { recursive: true });
await build({
  entryPoints: ["companion/tab-runner-entry.ts"],
  bundle: true,
  format: "iife",
  minify: true,
  outfile: ".cache/desktop/study-runner.js",
  target: "es2022",
  legalComments: "none",
});
