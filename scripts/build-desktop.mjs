import { build } from "esbuild";
import { cp, mkdir, readdir } from "node:fs/promises";

// Tauri embeds the full contents of dist. Do not embed separate browser packages.
for (const name of await readdir("dist", { recursive: true })) {
  if (/^companion([/\\]|$)|\.user\.js$|zenrich-[^/\\]*\.zip$/i.test(name))
    throw new Error("Unexpected browser distribution in desktop assets");
}
for (const file of ["LICENSE", "NOTICE", "THIRD_PARTY_NOTICES.md"])
  await cp(file, `dist/${file}`);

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
