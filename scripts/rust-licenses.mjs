import { execFileSync } from "node:child_process";
import {
  readFile,
  readdir,
  mkdir,
  copyFile,
  writeFile,
  cp,
} from "node:fs/promises";
import path from "node:path";
const host = execFileSync("rustc", ["-vV"], { encoding: "utf8" }).match(
  /host: (.+)/,
)[1];
const metadata = JSON.parse(
  execFileSync(
    "cargo",
    [
      "metadata",
      "--locked",
      "--format-version",
      "1",
      "--filter-platform",
      host,
      "--manifest-path",
      "src-tauri/Cargo.toml",
    ],
    { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 },
  ),
);
const index = [];
await mkdir("public/licenses/rust", { recursive: true });
for (const pkg of metadata.packages) {
  if (!pkg.source) continue;
  const root = path.dirname(pkg.manifest_path);
  const target = `public/licenses/rust/${pkg.name}@${pkg.version}`;
  await mkdir(target, { recursive: true });
  const licenses = [];
  for (const filename of await readdir(root)) {
    if (!/^(license|licence|copying|notice|copyright)([._-]|$)/i.test(filename))
      continue;
    try {
      await copyFile(path.join(root, filename), path.join(target, filename));
      licenses.push(filename);
    } catch (e) {
      if (e.code !== "EISDIR") throw e;
    }
  }
  if (pkg.license_file && !licenses.includes(pkg.license_file)) {
    await copyFile(
      path.join(root, pkg.license_file),
      path.join(target, "LICENSE.additional"),
    );
    licenses.push("LICENSE.additional");
  }
  if (!licenses.length) {
    const family = pkg.repository?.includes("madsmtm/objc2")
      ? "objc2"
      : pkg.name;
    try {
      await cp(`licenses/vendor/${family}`, target, { recursive: true });
      licenses.push("upstream notices");
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
    }
  }
  // Include unmodified source for MPL files and packages whose archive omits a license.
  if (
    pkg.license?.includes("MPL") ||
    !licenses.length ||
    licenses.includes("upstream notices")
  ) {
    await cp(root, path.join(target, "source"), {
      recursive: true,
      filter: (source) => !source.endsWith(".cargo-ok"),
    });
  }
  index.push({
    name: pkg.name,
    version: pkg.version,
    authors: pkg.authors,
    license: pkg.license,
    repository: pkg.repository,
    source: `https://crates.io/crates/${pkg.name}/${pkg.version}`,
    licenses,
  });
}
await writeFile(
  "public/licenses/rust/index.json",
  JSON.stringify(index, null, 2),
);
console.log(
  `Collected native dependency notices for ${index.length} crates (${host}).`,
);
