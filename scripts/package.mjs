import {
  mkdir,
  readdir,
  readFile,
  writeFile,
  copyFile,
} from "node:fs/promises";
import assert from "node:assert/strict";
import { unzipSync, zipSync } from "fflate";
import { createHash } from "node:crypto";
await mkdir("release", { recursive: true });
const files = {};
async function walk(dir, prefix = "") {
  for (const e of await readdir(dir, { withFileTypes: true })) {
    if (e.name === "extension" && dir.endsWith("companion")) continue;
    const p = `${dir}/${e.name}`;
    if (e.isDirectory()) await walk(p, prefix + e.name + "/");
    else files[prefix + e.name] = new Uint8Array(await readFile(p));
  }
}
await walk("dist");
files["README.md"] = new Uint8Array(await readFile("README.md"));
await writeFile("release/zenrich-web.zip", zipSync(files, { level: 6 }));
await copyFile(
  "dist/companion/zenrich-extension.zip",
  "release/zenrich-extension.zip",
);
await copyFile("dist/companion/zenrich.user.js", "release/zenrich.user.js");
const notice = await readFile("NOTICE", "utf8");
for (const name of ["zenrich-web.zip", "zenrich-extension.zip"]) {
  const entries = unzipSync(await readFile(`release/${name}`), {
    filter: (entry) => entry.name === "NOTICE",
  });
  assert.equal(Buffer.from(entries.NOTICE ?? []).toString(), notice, `${name} NOTICE`);
}
assert((await readFile("release/zenrich.user.js", "utf8")).includes(notice));
let hashes = "";
for (const file of await readdir("release"))
  if (file !== "SHA256SUMS")
    hashes +=
      createHash("sha256")
        .update(await readFile("release/" + file))
        .digest("hex") +
      "  " +
      file +
      "\n";
await writeFile("release/SHA256SUMS", hashes);
console.log("Release archives prepared with SHA-256 checksums.");
