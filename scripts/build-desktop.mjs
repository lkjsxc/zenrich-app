import { build } from "esbuild";
import { cp, mkdir, readdir } from "node:fs/promises";

// Tauri embeds the full contents of dist. Do not embed separate browser packages.
for (const name of await readdir("dist", { recursive: true })) {
  if (/^companion([/\\]|$)|\.user\.js$|zenrich-[^/\\]*\.zip$/i.test(name))
    throw new Error("Unexpected browser distribution in desktop assets");
}
for (const file of ["LICENSE", "NOTICE", "THIRD_PARTY_NOTICES.md"])
  await cp(file, `dist/${file}`);

// The desktop app runs these in university tabs: the Study runner in an isolated
// world (browser/study.rs), the volume in every page (browser/volume.rs).
// They are not web assets.
await mkdir(".cache/desktop", { recursive: true });
for (const [entry, name] of [
  ["tab-runner-entry", "study-runner"],
  ["tab-volume-entry", "tab-volume"],
])
  await build({
    entryPoints: [`companion/${entry}.ts`],
    bundle: true,
    format: "iife",
    minify: true,
    outfile: `.cache/desktop/${name}.js`,
    target: "es2022",
    legalComments: "none",
  });
